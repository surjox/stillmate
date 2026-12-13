import { createClient } from "@supabase/supabase-js";
import {
  captureParticipantSquare,
  calculateExportLayout,
  createFrameModels,
  createUploadCoordinator,
  drawImageWithFilter,
  formatSessionTimestamp,
  getCanvasFilter,
  getCoverCrop,
  getImageFilterForSource,
  getParticipantImageFilter,
  getParticipantPhotoFilter,
  getStableOperationId,
  isSessionSnapshotCurrent,
  isUploadContextCurrent,
  applyLocalPhotoConfirmation,
  canStartCountdown,
  encodeJpegCanvas,
  isUsableVideoFrame,
  normalizeFrameCount,
  waitForUsableVideoFrame,
} from "./capture-workflow.js";
import {
  filteredPhotoContract,
  isFilteredPhotoReceipt,
} from "./supabase/functions/stillmate-photos/photo-processing-contract.js";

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
const rightControls = document.querySelector(".right-controls");
const homeView = document.getElementById("homeView");
const workspaceView = document.getElementById("workspaceView");
const homeLink = document.getElementById("homeLink");
const openBoothHeader = document.getElementById("openBoothHeader");
const homeClassicButton = document.getElementById("homeClassicButton");
const homeTogetherButton = document.getElementById("homeTogetherButton");
const classicCardButton = document.getElementById("classicCardButton");
const togetherCardButton = document.getElementById("togetherCardButton");
const togetherGuide = document.getElementById("togetherGuide");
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
const themeToggle = document.getElementById("themeToggle");
const captionInput = document.getElementById("captionInput");
const captionPreview = document.getElementById("captionPreview");
const showTimestampToggle = document.getElementById("showTimestamp");
const cameraWorkflow = document.getElementById("cameraWorkflow");
const sessionWorkflow = document.getElementById("sessionWorkflow");
const sessionMessage = document.getElementById("sessionMessage");
const startSessionButton = document.getElementById("startSessionButton");
const cancelNewSessionButton = document.getElementById("cancelNewSessionButton");
const startNewSessionButton = document.getElementById("startNewSessionButton");
const photoEditorDialog = document.getElementById("photoEditorDialog");
const editorTitle = document.getElementById("editorTitle");
const editorDescription = document.getElementById("editorDescription");
const editorImage = document.getElementById("editorImage");
const editorFilterList = document.getElementById("editorFilterList");
const editorStatus = document.getElementById("editorStatus");
const editorApplyButton = document.getElementById("editorApplyButton");
const editorCancelButton = document.getElementById("editorCancelButton");
const editorCloseButton = document.getElementById("editorCloseButton");
const printDialog = document.getElementById("printDialog");
const printCloseButton = document.getElementById("printCloseButton");
const paperViewport = document.getElementById("paperViewport");
const paperFeed = document.getElementById("paperFeed");
const paperTrack = document.getElementById("paperTrack");
const printingStrip = document.getElementById("printingStrip");
const finishedStripWrap = document.getElementById("finishedStripWrap");
const finishedStrip = document.getElementById("finishedStrip");
const printStatus = document.getElementById("printStatus");
const downloadStripButton = document.getElementById("downloadStripButton");
const shareStripButton = document.getElementById("shareStripButton");
const printStripButton = document.getElementById("printStripButton");
const printAgainButton = document.getElementById("printAgainButton");

let frameCount = normalizeFrameCount(frameCountSelect.value);
const defaultFrameCount = normalizeFrameCount(
  frameCountSelect.querySelector("option[selected]")?.value || frameCountSelect.value,
);
let pendingFrameCount = frameCount;
let mode = "classic";
let participant = "A";
let selectedFilter = "natural";
let activeIndex = 0;
let countdownTimer = null;
let sessionTimer = null;
let sessionSeconds = 0;
let sessionTimestamp = new Date().toISOString();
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
let cameraStarting = false;
let collaborationStage = "classic";
let sessionStartPending = false;
let sessionSyncFailed = false;
let sessionCreationError = "";
let collaborationStageBeforeSetup = "completed";
let editingFrameIndex = -1;
let editingFilter = "natural";
let editingParticipant = null;
let editingSourceIsUnfiltered = true;
let editorSaving = false;
let editingSourceUrl = null;
let editorPreviewGeneration = 0;
const legacyFilterMessage =
  "This saved photograph already contains its capture filter. Its unfiltered original is unavailable, so its appearance is preserved and filter editing is disabled.";
let exportingStrip = false;
let currentExportBlob = null;
let currentExportUrl = null;
let currentExportFilename = "stillmate-photo-strip.jpg";
let printAnimationTimers = [];
let printSequenceActive = false;
const uploadCoordinator = createUploadCoordinator();
let mobileDockObserver = null;

const urlParams = new URLSearchParams(window.location.search);
const fragmentParams = new URLSearchParams(window.location.hash.slice(1));
sessionId = fragmentParams.get("session") || urlParams.get("session");
participantToken = fragmentParams.get("token") || urlParams.get("token");
mode = sessionId && participantToken ? "collab" : mode;
collaborationStage = mode === "collab" ? "loading" : "classic";
frameCountSelect.disabled = mode === "collab";
const startsInWorkspace = Boolean(sessionId && participantToken);
homeView.hidden = startsInWorkspace;
workspaceView.hidden = !startsInWorkspace;
document.body.classList.toggle("home-mode", !startsInWorkspace);

setSessionTimestamp(sessionTimestamp);

function setSessionTimestamp(timestamp) {
  sessionTimestamp = timestamp;
  const stripDate = document.getElementById("stripDate");
  stripDate.dateTime = new Date(timestamp).toISOString();
  stripDate.textContent = formatSessionTimestamp(timestamp);
}

function applyTheme(theme, persist = false) {
  if (theme !== "dark" && theme !== "light") theme = "light";
  document.documentElement.dataset.theme = theme;
  const nextTheme = theme === "dark" ? "light" : "dark";
  themeToggle.setAttribute("aria-label", `Switch to ${nextTheme} mode`);
  themeToggle.setAttribute("aria-pressed", String(theme === "dark"));
  themeToggle.title = `Switch to ${nextTheme} mode`;
  document.querySelector('meta[name="theme-color"]').content =
    theme === "dark" ? "#211B1A" : "#F5F0E8";
  if (persist) {
    try {
      localStorage.setItem("stillmate-theme", theme);
      hasSavedThemePreference = true;
    } catch {
      captureHint.textContent = "Theme changed, but this browser could not save the preference.";
    }
  }
}

applyTheme(document.documentElement.dataset.theme || "light");
let hasSavedThemePreference = false;
try {
  hasSavedThemePreference = Boolean(localStorage.getItem("stillmate-theme"));
} catch {
  hasSavedThemePreference = false;
}
const systemThemeQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
systemThemeQuery?.addEventListener?.("change", event => {
  if (!hasSavedThemePreference) applyTheme(event.matches ? "dark" : "light");
});

themeToggle.addEventListener("click", () => {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark", true);
});

function updateCaptionPreview() {
  captionPreview.textContent = captionInput.value.trim();
  photoStripEl.classList.toggle("has-caption", Boolean(captionPreview.textContent));
}

updateCaptionPreview();
captionInput.addEventListener("input", updateCaptionPreview);

showTimestampToggle.addEventListener("change", () => {
  photoStripEl.classList.toggle("no-timestamp", !showTimestampToggle.checked);
});

function updateMobileDockSpace() {
  if (!window.matchMedia("(max-width: 760px)").matches) {
    document.documentElement.style.removeProperty("--mobile-dock-space");
    return;
  }
  const dockHeight = Math.ceil(rightControls.getBoundingClientRect().height);
  document.documentElement.style.setProperty("--mobile-dock-space", `${dockHeight}px`);
}

if ("ResizeObserver" in window) {
  mobileDockObserver = new ResizeObserver(updateMobileDockSpace);
  mobileDockObserver.observe(rightControls);
} else {
  window.addEventListener("resize", updateMobileDockSpace);
}
updateMobileDockSpace();

function makeFrames() {
  frames = createFrameModels(frameCount);
  participantAFrameIndex = 0;
  participantBFrameIndex = 0;
  collabSessionStatus = "participant_a_capturing";
  activeIndex = mode === "collab" ? -1 : 0;
  if (activeIndex >= 0) {
    frames[activeIndex].state = "active";
    frames[activeIndex].filter = selectedFilter;
  }
}

function ensureActiveFrameVisible(index = activeIndex) {
  if (!window.matchMedia("(max-width: 760px)").matches || index < 0) return;
  requestAnimationFrame(() => {
    framesEl.querySelector(`.frame[data-index="${index}"]`)
      ?.scrollIntoView({ block: "center", behavior: "auto" });
  });
}

function showWorkspace() {
  homeView.hidden = true;
  workspaceView.hidden = false;
  document.body.classList.remove("home-mode");
  startSessionTimer();
  updateMobileDockSpace();
}

function showHome() {
  if (photoEditorDialog.open || printDialog.open) return;
  stopCamera();
  stopSessionPolling();
  clearInterval(sessionTimer);
  workspaceView.hidden = true;
  homeView.hidden = false;
  togetherGuide.hidden = true;
  document.body.classList.add("home-mode");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function markModeSelection(selectedMode) {
  document.querySelectorAll(".mode-option").forEach(option => {
    const isActive = option.dataset.mode === selectedMode;
    option.classList.toggle("active", isActive);
    option.setAttribute("aria-checked", String(isActive));
  });
}

async function setMode(nextMode) {
  if (nextMode === mode) return;
  mode = nextMode;
  markModeSelection(mode);
  sessionLabel.textContent = mode === "classic" ? "CLASSIC BOOTH" : "TOGETHER, APART";
  if (mode === "collab") {
    if (sessionId && participantToken) {
      collaborationStage = "loading";
      sessionSyncFailed = false;
      frameCountSelect.disabled = true;
      makeFrames();
      render();
      await loadCollaborativeSession();
      subscribeToCollaborativeSession();
      return;
    }

    pendingFrameCount = frameCount;
    frameCountSelect.value = String(pendingFrameCount);
    frameCountSelect.disabled = false;
    collaborationStage = "setup";
    sessionCreationError = "";
    stopCamera();
    makeFrames();
    captureHint.textContent = "Choose a frame count, then start your session.";
    render();
    return;
  }

  stopSessionPolling();
  collaborationStage = "classic";
  frameCount = pendingFrameCount;
  frameCountSelect.value = String(frameCount);
  frameCountSelect.disabled = false;
  setSessionTimestamp(new Date().toISOString());
  activeIndex = 0;
  makeFrames();
  render();
  if (!stream) void startCamera();
}

async function enterExperience(selectedMode) {
  showWorkspace();
  if (mode !== selectedMode) {
    await setMode(selectedMode);
    return;
  }

  markModeSelection(mode);
  if (mode === "classic") {
    sessionLabel.textContent = "CLASSIC BOOTH";
    render();
    if (activeIndex >= 0 && !stream) void startCamera();
    return;
  }

  sessionLabel.textContent = "TOGETHER, APART";
  if (sessionId && participantToken) {
    collaborationStage = "loading";
    sessionSyncFailed = false;
    await loadCollaborativeSession();
    subscribeToCollaborativeSession();
  } else {
    collaborationStage = "setup";
    render();
  }
}

homeLink.addEventListener("click", event => {
  event.preventDefault();
  showHome();
});
openBoothHeader.addEventListener("click", event => {
  event.preventDefault();
  void enterExperience("classic");
});
homeClassicButton.addEventListener("click", () => void enterExperience("classic"));
classicCardButton.addEventListener("click", () => void enterExperience("classic"));
homeTogetherButton.addEventListener("click", () => void enterExperience("collab"));
togetherCardButton.addEventListener("click", () => void enterExperience("collab"));

function markLocalStateChange() {
  localStateRevision += 1;
}

function canExportCurrentStrip() {
  const classicComplete = mode === "classic" &&
    frames.length === frameCount &&
    frames.every(item => item.state === "completed");
  const participantAComplete = participantAFrameIndex === frameCount;
  const collaborativeComplete = participantAComplete && participantBFrameIndex === frameCount;
  return classicComplete || (mode === "collab" && participantAComplete &&
    (participant === "A" || collaborativeComplete));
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
  cameraStatusText.title = status === "live" ? cameraStatusText.title : "";
  if (status !== "live") cameraStatusText.removeAttribute("aria-label");
}

function stopCamera() {
  cameraGeneration += 1;
  cameraReady = false;
  cameraStarting = false;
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

async function invokePhotoApi(body, { timeout = 20_000 } = {}) {
  if (!supabase) {
    throw new Error("Together, Apart needs VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY configured.");
  }
  const { data, error } = await supabase.functions.invoke("stillmate-photos", {
    body,
    timeout: body.action === "submit-photo" || body.action === "submit-filtered-photo" ? 90_000 : timeout,
  });
  if (error) {
    let responseBody = null;
    if (error.context?.json) {
      try {
        responseBody = await error.context.json();
      } catch {
        responseBody = null;
      }
    }
    const timedOut = error.context?.name === "AbortError" ||
      error.context?.name === "TimeoutError";
    const message = timedOut
      ? "The request timed out. Retry the same action; its operation is safe to repeat."
      : responseBody?.error || error.message || "Supabase request failed.";
    const apiError = new Error(message);
    apiError.status = error.context?.status || error.response?.status || 0;
    apiError.retryAfterSeconds = Number(error.context?.headers?.get?.("Retry-After")) || 0;
    throw apiError;
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

async function sha256Base64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function setSessionLink(session, token) {
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = new URLSearchParams({ session, token }).toString();
  history.replaceState(null, "", url);
}

async function createCollaborativeSession() {
  const requestedFrameCount = normalizeFrameCount(frameCountSelect.value);
  const created = await invokePhotoApi({
    action: "create-session",
    frameCount: requestedFrameCount,
  });
  if (created.frameCount !== requestedFrameCount ||
      typeof created.sessionId !== "string" ||
      !/^[a-f0-9]{64}$/i.test(created.token || "") ||
      !/^[a-f0-9]{64}$/i.test(created.invitationToken || "")) {
    throw new Error("The new session response was incomplete. The previous strip was kept.");
  }

  const previousSessionId = sessionId;
  stopSessionPolling();
  clearInterval(countdownTimer);
  stopCamera();
  sessionId = created.sessionId;
  participantToken = created.token;
  invitationToken = created.invitationToken;
  participant = "A";
  frameCount = requestedFrameCount;
  frameCountSelect.value = String(frameCount);
  frameCountSelect.disabled = true;
  selectedFilter = "natural";
  activeIndex = -1;
  collaborationStage = "loading";
  sessionSyncFailed = false;
  sessionStartPending = false;
  if (previousSessionId && previousSessionId !== sessionId) {
    try {
      sessionStorage.removeItem(`stillmate-invite:${previousSessionId}`);
    } catch {
      captureHint.textContent = "The previous invitation could not be cleared from this browser.";
    }
  }
  try {
    sessionStorage.setItem(`stillmate-invite:${sessionId}`, invitationToken);
  } catch {
    captureHint.textContent = "Session created. Keep the invitation link open so it can be shared.";
  }
  setSessionLink(sessionId, participantToken);
  setSessionTimestamp(created.createdAt || new Date().toISOString());
  sessionSeconds = 0;
  sessionTime.textContent = "00:00";
  startSessionTimer();
  makeFrames();
  render();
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
    const previousActiveIndex = activeIndex;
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
    sessionSyncFailed = false;
    if (refreshPhotoUrls) lastPhotoUrlRefreshAt = Date.now();
    participant = result.participant;
    if (result.createdAt) setSessionTimestamp(result.createdAt);
    frameCount = normalizeFrameCount(result.frameCount);
    frameCountSelect.value = String(frameCount);
    frameCountSelect.disabled = true;
    collabSessionStatus = result.status;
    participantAFrameIndex = 0;
    participantBFrameIndex = 0;

    const photosByFrame = createFrameModels(frameCount);
    for (const photo of result.photos) {
      const frame = photosByFrame[photo.frame_number - 1];
      if (!frame) continue;
      const property = photo.participant === "A" ? "participantAPhoto" : "participantBPhoto";
      const sourceProperty = photo.participant === "A" ? "participantASourcePhoto" : "participantBSourcePhoto";
      const processedProperty = photo.participant === "A"
        ? "participantAPhotoProcessed"
        : "participantBPhotoProcessed";
      const idProperty = photo.participant === "A" ? "participantAPhotoId" : "participantBPhotoId";
      const suffix = photo.participant === "A" ? "A" : "B";
      const previous = previousFrames[photo.frame_number - 1];
      const cachedUrl = previous?.[idProperty] === photo.id ? previous[property] : null;
      const cachedSourceUrl = previous?.[idProperty] === photo.id ? previous[sourceProperty] : null;
      frame[property] = photo.processed_signed_url || photo.signed_url || cachedUrl;
      frame[sourceProperty] = photo.source_signed_url || cachedSourceUrl;
      frame[processedProperty] = photo.processed_image === true;
      frame[idProperty] = photo.id;
      const sourceIsUnfiltered = photo.source_is_unfiltered === true;
      const uploadFilter = photo.upload_filter || photo.filter || "natural";
      frame[`filter${suffix}`] = sourceIsUnfiltered ? photo.filter || "natural" : uploadFilter;
      frame[`uploadFilter${suffix}`] = uploadFilter;
      frame[`sourceIsUnfiltered${suffix}`] = sourceIsUnfiltered;
      if (!frame[property]) throw new Error("A stored photograph is missing its authorized image URL.");
    }

    frames = photosByFrame.map((photoFrame, index) => {
      const photoA = photoFrame.participantAPhoto || null;
      const photoB = photoFrame.participantBPhoto || null;
      if (photoA) participantAFrameIndex += 1;
      if (photoB) participantBFrameIndex += 1;
      return {
        ...photoFrame,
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
          pendingProcessedA: restored.pendingProcessedA,
          pendingProcessedB: restored.pendingProcessedB,
          filterA: participant === "A"
            ? restored.pendingFilter || restored.filterA
            : currentFrame.filterA,
          filterB: participant === "B"
            ? restored.pendingFilter || restored.filterB
            : currentFrame.filterB,
          sourceIsUnfilteredA: participant === "A"
            ? true
            : currentFrame.sourceIsUnfilteredA,
          sourceIsUnfilteredB: participant === "B"
            ? true
            : currentFrame.sourceIsUnfilteredB,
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
      if (participantAFrameIndex >= frameCount) {
        collabSessionStatus = participantBFrameIndex >= frameCount
          ? "completed"
          : "waiting_for_participant_b";
        collaborationStage = participantBFrameIndex >= frameCount ? "completed" : "waiting_for_b";
        activeIndex = -1;
        if (!invitationToken) {
          try {
            invitationToken = sessionStorage.getItem(`stillmate-invite:${sessionId}`);
          } catch {
            invitationToken = null;
          }
        }
        showInvitePanel();
        if (collabSessionStatus === "completed") captureHint.textContent = "Strip complete";
      } else {
        activeIndex = frames.findIndex(frame => !frame.participantAPhoto);
        collabSessionStatus = "participant_a_capturing";
        collaborationStage = "capturing";
      }
    } else if (participantAFrameIndex < frameCount) {
      collaborationStage = "waiting_for_a";
      activeIndex = -1;
      captureHint.textContent = "Waiting for Participant A";
    } else if (participantBFrameIndex >= frameCount) {
      collabSessionStatus = "completed";
      collaborationStage = "completed";
      activeIndex = -1;
      captureHint.textContent = "Strip complete";
    } else {
      collabSessionStatus = "participant_b_capturing";
      collaborationStage = "capturing";
      activeIndex = frames.findIndex(frame => !frame.participantBPhoto);
    }

    if (activeIndex >= 0) {
      if (!restoredTransient) {
        frames[activeIndex].state = "active";
        frames[activeIndex][`filter${participant}`] = selectedFilter;
        captureHint.textContent = "Camera preview is active";
      }
    }
    if (restoredTransient) {
      collaborationStage = "capturing";
    }
    sessionLabel.textContent = "TOGETHER, APART";
    render();

    if (activeIndex >= 0 && frames[activeIndex].state === "active" && !cameraReady && !cameraStarting) {
      void startCamera();
    }
    else if (activeIndex < 0 && stream) stopCamera();
    if (activeIndex >= 0 && activeIndex !== previousActiveIndex) ensureActiveFrameVisible(activeIndex);
  } catch (error) {
    captureHint.textContent = `Session unavailable: ${error.message}`;
    if (error.message.toLowerCase().includes("expired")) stopSessionPolling();
    sessionSyncFailed = true;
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

  if (cameraReady || cameraStarting) return;
  const generation = ++cameraGeneration;
  cameraStarting = true;
  cameraReady = false;
  captureButton.disabled = true;
  try {
    setCameraStatus("connecting");
    retryButton.hidden = true;
    const newStream = await getCameraStream();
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
    const settings = stream.getVideoTracks()[0]?.getSettings?.() || {};
    const cameraWidth = settings.width || videoEl.videoWidth;
    const cameraHeight = settings.height || videoEl.videoHeight;
    if (cameraWidth && cameraHeight) {
      cameraStatusText.title = `Camera capture resolution: ${cameraWidth} × ${cameraHeight}`;
      cameraStatusText.setAttribute(
        "aria-label",
        `Camera live, capture resolution ${cameraWidth} by ${cameraHeight} pixels`
      );
    }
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
  } finally {
    if (generation === cameraGeneration) cameraStarting = false;
  }
}

async function getCameraStream() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: "user" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        frameRate: { ideal: 30 }
      },
      audio: false
    });
  } catch (error) {
    if (!["OverconstrainedError", "ConstraintNotSatisfiedError"].includes(error.name)) throw error;
    return navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "user" } },
      audio: false
    });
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
  videoEl.className = `camera-preview${cameraReady && isUsableVideoFrame(videoEl) ? "" : " camera-pending"}`;
  videoEl.style.filter = getCanvasFilter(filter);
  return videoEl;
}

function makeCameraLoading() {
  const loading = document.createElement("div");
  loading.className = "camera-loading";
  loading.textContent = "Connecting camera";
  return loading;
}

function appendFrameEditButton(frameEl, frameIndex, participantToEdit = null) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "frame-edit-button";
  button.textContent = "Edit";
  button.setAttribute(
    "aria-label",
    `Edit filter for frame ${frameIndex + 1}${participantToEdit ? `, Participant ${participantToEdit}` : ""}`,
  );
  button.addEventListener("click", event => {
    event.stopPropagation();
    openPhotoEditor(frameIndex, participantToEdit);
  });
  frameEl.appendChild(button);
}

function render() {
  framesEl.innerHTML = "";
  photoStripEl.classList.toggle("collaborative", mode === "collab");
  stripColumnEl.classList.toggle("collaborative", mode === "collab");

  frames.forEach((frame, index) => {
    const frameEl = document.createElement("div");
    const hasPhotoA = Boolean(frame.participantAPhoto || frame.dataA);
    const hasPhotoB = Boolean(frame.participantBPhoto || frame.dataB);
    const visuallyCompleted = mode === "collab" && hasPhotoA && hasPhotoB;
    frameEl.className = `frame ${visuallyCompleted ? "completed" : frame.state}`;
    if (mode === "collab" && (hasPhotoA || hasPhotoB)) frameEl.classList.add("has-photo");
    frameEl.dataset.index = String(index);

    if (mode === "classic") {
      if (frame.state === "active" || frame.state === "countdown") {
        frameEl.appendChild(makeCameraPreview(frame.filter));
        if (!cameraReady || !isUsableVideoFrame(videoEl)) frameEl.appendChild(makeCameraLoading());
      } else if (frame.state === "review") {
        frameEl.appendChild(makeImage(frame.reviewDataUrl, `Review photograph ${index + 1}`, frame.filter, "review-image"));
      } else if (frame.state === "completed") {
        frameEl.appendChild(makeImage(frame.dataUrl, `Completed photograph ${index + 1}`, frame.filter, "completed-image"));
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

    if (mode === "classic" && frame.state === "completed") {
      appendFrameEditButton(frameEl, index);
    } else if (mode === "collab") {
      const ownPhoto = participant === "A" ? hasPhotoA : hasPhotoB;
      if (ownPhoto) appendFrameEditButton(frameEl, index, participant);
    }

    if (frame.state === "countdown" && mode === "classic") {
      const countdown = document.createElement("div");
      countdown.className = "countdown-overlay";
      countdown.id = "countdownOverlay";
      frameEl.appendChild(countdown);
    }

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
  img.className = className;
  img.style.filter = getCanvasFilter(filter);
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
  const filterA = getParticipantImageFilter(frame, "A");
  const filterB = getParticipantImageFilter(frame, "B");

  if (frame.state === "completed" || (photoA && photoB)) {
    frame.participantAPhoto = photoA;
    frame.participantBPhoto = photoB;
    left.appendChild(makeImage(photoA, "Participant A photograph", filterA, "completed-image"));
    right.appendChild(makeImage(photoB, "Participant B photograph", filterB, "completed-image"));
  } else if (frame.state === "review") {
    if (participant === "A") {
      left.appendChild(makeImage(
        frame.pendingProcessedA || frame.reviewDataUrl,
        "Participant A review",
        "natural",
        "review-image",
      ));
      right.className += " placeholder-half";
      right.innerHTML = "<span>Participant B<br>waiting</span>";
    } else {
      if (photoA) left.appendChild(makeImage(photoA, "Participant A photograph", filterA, "completed-image"));
      else {
        left.className += " placeholder-half";
        left.innerHTML = "<span>Participant A<br>waiting</span>";
      }
      right.appendChild(makeImage(
        frame.pendingProcessedB || frame.reviewDataUrl,
        "Participant B review",
        "natural",
        "review-image",
      ));
    }
  } else if (frame.state === "active" || frame.state === "countdown") {
    if (participant === "A") {
      left.className += " video-mirrored";
      left.appendChild(makeCameraPreview(frame.filterA || selectedFilter));
      if (!cameraReady || !isUsableVideoFrame(videoEl)) left.appendChild(makeCameraLoading());
      right.className += " placeholder-half";
      right.innerHTML = "<span>Participant B<br>waiting</span>";
      if (frame.state === "countdown") appendCountdown(left);
    } else {
      if (photoA) {
        left.appendChild(makeImage(photoA, "Participant A photograph", filterA, "completed-image"));
      } else {
        left.className += " placeholder-half";
        left.innerHTML = "<span>Participant A<br>waiting</span>";
      }
      right.className += " video-mirrored";
      right.appendChild(makeCameraPreview(frame.filterB || selectedFilter));
      if (!cameraReady || !isUsableVideoFrame(videoEl)) right.appendChild(makeCameraLoading());
      if (frame.state === "countdown") appendCountdown(right);
    }
  } else if (frame.state === "empty") {
    if (photoA) {
      left.appendChild(makeImage(photoA, "Participant A photograph", filterA, "completed-image"));
    } else {
      left.className += " placeholder-half";
    }
    if (photoB) {
      right.appendChild(makeImage(photoB, "Participant B photograph", filterB, "completed-image"));
    } else {
      right.className += " placeholder-half";
    }
  } else if (frame.state === "error") {
    if (participant === "A") {
      left.appendChild(makeError(frame.error));
      right.className += " placeholder-half";
      right.innerHTML = "<span>Participant B<br>waiting</span>";
    } else {
      if (photoA) {
        left.appendChild(makeImage(photoA, "Participant A photograph", filterA, "completed-image"));
      } else {
        left.className += " placeholder-half";
        left.innerHTML = "<span>Participant A<br>waiting</span>";
      }
      right.appendChild(makeError(frame.error));
    }
  }

  split.append(left, right);
  frameEl.appendChild(split);
}

function updateChrome() {
  const frame = getActiveFrame();
  togetherGuide.hidden = mode !== "collab" || !homeView.hidden;
  const guideCurrentStep = mode !== "collab" ? -1
    : collaborationStage === "setup" || collaborationStage === "loading" ? 0
      : collaborationStage === "waiting_for_b" && participant === "A" ? 2
        : participant === "B" || collaborationStage === "completed" ? 3
          : 1;
  togetherGuide.querySelectorAll("li").forEach((item, index) => {
    item.classList.toggle("is-complete", index < guideCurrentStep);
    item.classList.toggle("is-current", index === guideCurrentStep);
  });
  const classicComplete = mode === "classic" &&
    frames.length === frameCount &&
    frames.every(item => item.state === "completed");
  const participantAComplete = participantAFrameIndex === frameCount;
  const collaborativeComplete = participantAComplete && participantBFrameIndex === frameCount;
  const canExport = canExportCurrentStrip();
  const setup = mode === "collab" && collaborationStage === "setup";
  const loading = mode === "collab" && collaborationStage === "loading";
  const waiting = mode === "collab" &&
    (collaborationStage === "waiting_for_a" || collaborationStage === "waiting_for_b");
  const complete = mode === "collab" && collaborationStage === "completed";
  const showSessionWorkflow = setup || loading || waiting || complete || classicComplete;
  sessionWorkflow.hidden = !showSessionWorkflow;
  cameraWorkflow.hidden = mode === "collab"
    ? collaborationStage !== "capturing"
    : activeIndex < 0;
  frameCountSelect.disabled = mode === "collab" && !setup;

  if (setup) {
    sessionMessage.textContent = sessionCreationError
      ? `Could not create session: ${sessionCreationError} Your existing strip is unchanged.`
      : sessionId
        ? `Choose ${pendingFrameCount} frames for a new session. Your completed strip remains available until creation succeeds.`
        : `Choose ${pendingFrameCount} frames. Both participants will capture the same number.`;
  } else if (loading) {
    sessionMessage.textContent = sessionStartPending
      ? "Creating your new private session…"
      : sessionSyncFailed
        ? captureHint.textContent
        : "Loading the shared session…";
  } else if (collaborationStage === "waiting_for_a") {
    sessionMessage.textContent = "Waiting for Participant A to finish the selected frames.";
  } else if (collaborationStage === "waiting_for_b") {
    sessionMessage.textContent = "Your photos are ready. Share the invitation link; the export action is below it.";
  } else if (complete) {
    sessionMessage.textContent = `Together, Apart is complete — ${frameCount} frames from each participant.`;
  } else if (classicComplete) {
    sessionMessage.textContent = "Your photostrip is ready to export or edit.";
  }

  startSessionButton.hidden = !setup;
  startSessionButton.disabled = sessionStartPending;
  startSessionButton.textContent = sessionId ? "Create New Session" : "Start Session";
  cancelNewSessionButton.hidden = !(setup && sessionId &&
    (collabSessionStatus === "completed" || collabSessionStatus === "waiting_for_participant_b"));
  retrySessionButton.hidden = !(loading && sessionSyncFailed);
  startNewSessionButton.hidden = !(complete ||
    (waiting && collaborationStage === "waiting_for_b" && participant === "A"));
  invitePanel.hidden = !(mode === "collab" &&
    collaborationStage === "waiting_for_b" &&
    participant === "A" &&
    Boolean(invitationToken));
  exportButton.hidden = !canExport;
  exportButton.disabled = !canExport || exportingStrip;

  if (setup) {
    frameStatus.textContent = `${pendingFrameCount} FRAMES SELECTED`;
  } else if (activeIndex >= 0) {
    frameStatus.textContent = `FRAME ${activeIndex + 1} OF ${frameCount}`;
  } else if (complete || classicComplete) {
    frameStatus.textContent = "STRIP COMPLETE";
  } else if (collaborationStage === "waiting_for_a" || collaborationStage === "waiting_for_b") {
    frameStatus.textContent = collaborationStage === "waiting_for_b"
      ? "WAITING FOR PARTICIPANT B"
      : "WAITING FOR PARTICIPANT A";
  } else {
    frameStatus.textContent = "LOADING SESSION";
  }
  stepCount.textContent = `${String(activeIndex >= 0 ? activeIndex + 1 : frameCount).padStart(2, "0")} / ${String(frameCount).padStart(2, "0")}`;

  if (frame?.state === "review") {
    captureButton.disabled = true;
    reviewActions.hidden = false;
    confirmButton.disabled = Boolean(frame.uploading);
    confirmButton.textContent = frame.uploading
      ? "Uploading…"
      : frame.uploadAttempted ? "Retry upload" : "Confirm";
    confirmButton.dataset.loading = String(Boolean(frame.uploading));
    retakeButton.disabled = Boolean(frame.uploadAttempted);
  } else if (frame?.state === "error") {
    captureButton.disabled = true;
    reviewActions.hidden = true;
  } else if (frame?.state === "active") {
    captureButton.disabled = !cameraReady || !isUsableVideoFrame(videoEl);
    reviewActions.hidden = true;
  } else {
    captureButton.disabled = true;
    reviewActions.hidden = true;
  }

  document.querySelectorAll(".filter-button").forEach(button => {
    const isActive = button.dataset.filter === selectedFilter;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-checked", String(isActive));
  });
}

function openPhotoEditor(index, participantToEdit = null) {
  const frame = frames[index];
  if (!frame) return;

  if (mode === "classic") {
    if (frame.state !== "completed") return;
    editingParticipant = null;
    editingSourceUrl = frame.dataUrl;
    editorImage.src = editingSourceUrl;
    editingFilter = frame.filter;
    editingSourceIsUnfiltered = true;
  } else {
    if (participantToEdit !== participant) return;
    const photo = participant === "A" ? frame.participantAPhoto : frame.participantBPhoto;
    if (!photo) return;
    editingParticipant = participant;
    editingSourceUrl = frame[`participant${participant}SourcePhoto`] ||
      (frame[`participant${participant}PhotoProcessed`] ? null : photo);
    editorImage.src = editingSourceUrl || photo;
    editingFilter = getParticipantPhotoFilter(frame, participant);
    editingSourceIsUnfiltered =
      frame[`sourceIsUnfiltered${participant}`] === true && Boolean(editingSourceUrl);
  }

  editingFrameIndex = index;
  editorTitle.textContent = `Edit frame ${index + 1}`;
  editorDescription.textContent = mode === "collab"
    ? `Only Participant ${participant}'s photograph will change.`
    : "Changes apply only to this photograph.";
  editorStatus.textContent = editingSourceIsUnfiltered
    ? ""
    : legacyFilterMessage;
  editorStatus.classList.toggle("error", false);
  updateEditorPreview();
  photoEditorDialog.showModal();
}

function updateEditorPreview() {
  const generation = ++editorPreviewGeneration;
  const previewFilter = getImageFilterForSource(
    editingFilter,
    editingSourceIsUnfiltered,
  );
  editorImage.style.filter = getCanvasFilter(previewFilter);
  const canEditFilter = mode !== "collab" || editingSourceIsUnfiltered;
  editorFilterList.querySelectorAll(".filter-button").forEach(button => {
    const selected = button.dataset.filter === editingFilter;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-checked", String(selected));
    button.disabled = !canEditFilter;
  });
  editorApplyButton.disabled = !canEditFilter;
  if (mode === "collab" && canEditFilter) {
    editorImage.src = editingSourceUrl;
    editorImage.style.filter = getCanvasFilter(editingFilter);
    void renderFilteredJpeg(editingSourceUrl, editingFilter).then(processedImage => {
      if (generation !== editorPreviewGeneration || editingFrameIndex < 0) return;
      editorImage.src = processedImage;
      editorImage.style.filter = "none";
    }).catch(error => {
      if (generation !== editorPreviewGeneration || editingFrameIndex < 0) return;
      editorStatus.textContent = `Could not render filter preview: ${error.message}`;
      editorStatus.classList.add("error");
    });
  }
}

function closePhotoEditor() {
  if (editorSaving) return;
  editorPreviewGeneration += 1;
  if (photoEditorDialog.open) photoEditorDialog.close();
  editingFrameIndex = -1;
  editingParticipant = null;
  editingSourceUrl = null;
  editorImage.removeAttribute("src");
}

async function applyEditedFilter() {
  const frame = frames[editingFrameIndex];
  if (!frame || editorSaving) return;
  if (mode === "collab" && !editingSourceIsUnfiltered) {
    editorStatus.textContent = legacyFilterMessage;
    return;
  }
  if (mode === "classic") {
    frame.filter = editingFilter;
    markLocalStateChange();
    render();
    closePhotoEditor();
    return;
  }

  const requestSessionId = sessionId;
  const requestParticipant = participant;
  editorSaving = true;
  editorApplyButton.disabled = true;
  editorCancelButton.disabled = true;
  editorCloseButton.disabled = true;
  editorStatus.textContent = "Saving your filter…";
  editorStatus.classList.remove("error");
  try {
    const processedImage = await renderFilteredJpeg(editingSourceUrl, editingFilter);
    const processedImageBase64 = processedImage.slice(processedImage.indexOf(",") + 1);
    const processedImageSha256 = await sha256Base64(processedImageBase64);
    const result = await invokePhotoApi({
      action: "update-photo-filter",
      sessionId: requestSessionId,
      token: participantToken,
      frameNumber: editingFrameIndex + 1,
      filter: editingFilter,
      processingContract: filteredPhotoContract,
      processedImageBase64,
      processedImageSha256,
    });
    if (!isFilteredPhotoReceipt(result, {
      filter: editingFilter,
      processedImageSha256,
    })) {
      throw new Error("The photo service did not confirm the filtered image. Update the stillmate-photos function and retry.");
    }
    if (sessionId !== requestSessionId || participant !== requestParticipant ||
        editingFrameIndex < 0 || frames[editingFrameIndex] !== frame) {
      return;
    }
    frame[`filter${requestParticipant}`] = result.filter;
    frame[`uploadFilter${requestParticipant}`] = result.upload_filter;
    frame[`sourceIsUnfiltered${requestParticipant}`] = result.source_is_unfiltered;
    frame[`participant${requestParticipant}Photo`] = processedImage;
    frame[`data${requestParticipant}`] = processedImage;
    frame[`participant${requestParticipant}PhotoProcessed`] = result.processed_image === true;
    frame[`participant${requestParticipant}SourcePhoto`] = editingSourceUrl;
    markLocalStateChange();
    render();
    editorSaving = false;
    closePhotoEditor();
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    editorStatus.textContent = errorMessage.toLowerCase().includes("unsupported action")
      ? "This session is using an older Stillmate photo service. Apply the filter-editing migration and deploy the latest stillmate-photos function, then retry."
      : `Could not save filter: ${errorMessage}`;
    editorStatus.classList.add("error");
  } finally {
    editorSaving = false;
    editorApplyButton.disabled = mode === "collab" && !editingSourceIsUnfiltered;
    editorCancelButton.disabled = false;
    editorCloseButton.disabled = false;
  }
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
  if (mode === "classic") {
    frame.filter = selectedFilter;
  } else {
    frame[`filter${participant}`] = selectedFilter;
    frame[`uploadFilter${participant}`] = selectedFilter;
    frame[`sourceIsUnfiltered${participant}`] = true;
  }
  frame.pendingFilter = selectedFilter;
  frame.state = "countdown";
  markLocalStateChange();
  captureButton.disabled = true;
  let count = 3;
  clearInterval(countdownTimer);
  render();
  ensureActiveFrameVisible(frameIndex);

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
  const sourceWidth = source.videoWidth;
  const sourceHeight = source.videoHeight;
  if (!sourceWidth || !sourceHeight) {
    throw new Error("The camera has not produced a usable frame.");
  }
  return getCoverCrop(sourceWidth, sourceHeight, destWidth / destHeight);
}

function drawCoverVideo(ctx, source, x, y, width, height) {
  const crop = getVisibleSourceRect(source, width, height);
  ctx.save();
  ctx.translate(x + width, y);
  ctx.scale(-1, 1);
  ctx.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, width, height);
  ctx.restore();
}

async function capturePhoto(frameIndex, frame) {
  if (activeIndex !== frameIndex || frames[frameIndex] !== frame || frame.state !== "countdown") return;
  try {
    await waitForUsableVideoFrame(videoEl, { timeoutMs: 4000, requireFreshFrame: true });
    if (activeIndex !== frameIndex || frames[frameIndex] !== frame || frame.state !== "countdown") return;
    const filter = frame.pendingFilter || frame.filter;
    const capturedSource = captureParticipantSquare(canvasEl, videoEl, drawCoverVideo);
    const capturedImage = mode === "collab"
      ? await renderFilteredJpeg(capturedSource, filter)
      : capturedSource;
    if (activeIndex !== frameIndex || frames[frameIndex] !== frame || frame.state !== "countdown") return;
    if (mode === "classic") {
      frame.reviewDataUrl = capturedImage;
      frame.filter = filter;
      frame.state = "review";
      captureHint.textContent = "Review your photograph";
    } else {
      frame.reviewDataUrl = capturedImage;
      if (participant === "A") {
        frame.pendingA = capturedSource;
        frame.pendingProcessedA = capturedImage;
      } else {
        frame.pendingB = capturedSource;
        frame.pendingProcessedB = capturedImage;
      }
      frame[`filter${participant}`] = filter;
      frame[`uploadFilter${participant}`] = filter;
      frame[`sourceIsUnfiltered${participant}`] = true;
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
    frame.filter = frame.pendingFilter || frame.filter;
    frame.pendingFilter = null;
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
  if (mode === "classic") ensureActiveFrameVisible(activeIndex);
});

async function submitCollaborativePhoto(frame) {
  const uploadSessionId = sessionId;
  const uploadParticipant = participant;
  const uploadToken = participantToken;
  const frameNumber = frame.index + 1;
  const filter = frame.pendingFilter || frame[`filter${uploadParticipant}`] || "natural";
  const sourceImageData = uploadParticipant === "A" ? frame.pendingA : frame.pendingB;
  const processedProperty = uploadParticipant === "A" ? "pendingProcessedA" : "pendingProcessedB";
  if (!sourceImageData) throw new Error("The captured source photograph is missing.");
  if (!frame[processedProperty]) {
    frame[processedProperty] = await renderFilteredJpeg(sourceImageData, filter);
    frame.reviewDataUrl = frame[processedProperty];
    render();
  }
  const processedImageData = frame[processedProperty];
  const sourceImageBase64 = sourceImageData.slice(sourceImageData.indexOf(",") + 1);
  const processedImageBase64 = processedImageData.slice(processedImageData.indexOf(",") + 1);
  const [sourceImageSha256, processedImageSha256] = await Promise.all([
    sha256Base64(sourceImageBase64),
    sha256Base64(processedImageBase64),
  ]);
  const operationStorageKey = `stillmate-upload:${uploadSessionId}:${uploadParticipant}:${frameNumber}`;
  const operationId = getStableOperationId(
    frame,
    operationStorageKey,
    sessionStorage,
    () => crypto.randomUUID()
  );
  if (frame.operationStorageUnavailable) {
    captureHint.textContent = "Keep this tab open while the upload finishes so a retry can reuse its operation.";
  }
  const uploadContext = {
    sessionId: uploadSessionId,
    participant: uploadParticipant,
    frameNumber,
    operationId,
  };
  const uploadKey = `${uploadSessionId}:${uploadParticipant}:${frameNumber}`;

  const uploadResult = await uploadCoordinator.run(uploadKey, () => invokePhotoApi({
    action: "submit-photo",
    sessionId: uploadSessionId,
    token: uploadToken,
    frameNumber,
    operationId,
    filter,
    processingContract: filteredPhotoContract,
    imageBase64: sourceImageBase64,
    sourceImageSha256,
    processedImageBase64,
    processedImageSha256,
  }));
  if (!isFilteredPhotoReceipt(uploadResult, {
    filter,
    sourceImageSha256,
    processedImageSha256,
  })) {
    throw new Error("The photo service did not verify the stored filtered image. Your capture is still available; retry the same confirmation.");
  }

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
    processedImageData,
    filter,
    selectedFilter,
    sourceImageData,
  );

  participantAFrameIndex = frames.filter(item => item.participantAPhoto).length;
  participantBFrameIndex = frames.filter(item => item.participantBPhoto).length;
  activeIndex = progress.nextIndex;
  collabSessionStatus = progress.status;
  if (activeIndex >= 0) {
    captureHint.textContent = "Camera preview is active";
  } else {
    if (uploadParticipant === "A") {
      showInvitePanel();
    } else {
      captureHint.textContent = "Strip complete";
    }
  }
  render();
  if (activeIndex >= 0) ensureActiveFrameVisible(activeIndex);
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
}

retakeButton.addEventListener("click", () => {
  const frame = frames[activeIndex];
  if (!frame || frame.uploadAttempted) return;
  frame.reviewDataUrl = null;
  frame.pendingA = null;
  frame.pendingB = null;
  frame.pendingProcessedA = null;
  frame.pendingProcessedB = null;
  frame.pendingFilter = null;
  frame.state = "active";
  markLocalStateChange();
  captureHint.textContent = "Camera preview is active";
  captureButton.disabled = !cameraReady || !isUsableVideoFrame(videoEl);
  retryButton.hidden = true;
  render();
  ensureActiveFrameVisible();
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

startSessionButton.addEventListener("click", async () => {
  if (mode !== "collab" || collaborationStage !== "setup" || sessionStartPending) return;
  sessionStartPending = true;
  sessionCreationError = "";
  render();
  try {
    await createCollaborativeSession();
  } catch (error) {
    sessionCreationError = error.message || "Unknown session creation error.";
    collaborationStage = "setup";
    captureHint.textContent = sessionCreationError;
  } finally {
    sessionStartPending = false;
    render();
  }
});

startNewSessionButton.addEventListener("click", () => {
  if (mode !== "collab" ||
      !["completed", "waiting_for_b"].includes(collaborationStage)) return;
  stopSessionPolling();
  clearInterval(countdownTimer);
  stopCamera();
  collaborationStageBeforeSetup = collaborationStage;
  collaborationStage = "setup";
  sessionStartPending = false;
  sessionSyncFailed = false;
  sessionCreationError = "";
  pendingFrameCount = defaultFrameCount;
  frameCountSelect.value = String(pendingFrameCount);
  frameCountSelect.disabled = false;
  captureHint.textContent = "Choose a frame count for your new session.";
  render();
});

cancelNewSessionButton.addEventListener("click", () => {
  if (mode !== "collab" || collaborationStage !== "setup" ||
      !["completed", "waiting_for_participant_b"].includes(collabSessionStatus)) return;
  pendingFrameCount = frameCount;
  frameCountSelect.value = String(frameCount);
  frameCountSelect.disabled = true;
  collaborationStage = collaborationStageBeforeSetup;
  sessionCreationError = "";
  subscribeToCollaborativeSession();
  render();
});

editorFilterList.querySelectorAll(".filter-button").forEach(button => {
  button.addEventListener("click", () => {
    if (editorSaving || (mode === "collab" && !editingSourceIsUnfiltered)) return;
    editingFilter = button.dataset.filter;
    editorStatus.textContent = editingSourceIsUnfiltered ? "" : legacyFilterMessage;
    editorStatus.classList.remove("error");
    updateEditorPreview();
  });
});
editorApplyButton.addEventListener("click", () => void applyEditedFilter());
editorCancelButton.addEventListener("click", closePhotoEditor);
editorCloseButton.addEventListener("click", closePhotoEditor);
photoEditorDialog.addEventListener("cancel", event => {
  if (editorSaving) event.preventDefault();
  else closePhotoEditor();
});

document.querySelectorAll(".filter-button").forEach(button => {
  if (button.closest("#editorFilterList")) return;
  button.addEventListener("click", () => {
    selectedFilter = button.dataset.filter;
    const active = getActiveFrame();
    if (active) {
      if (mode === "classic") {
        active.filter = selectedFilter;
      } else {
        active[`filter${participant}`] = selectedFilter;
      }
      if (["active", "countdown", "review"].includes(active.state) && !active.uploadAttempted) {
        active.pendingFilter = selectedFilter;
      }
    }
    markLocalStateChange();
    render();
  });
});

document.querySelectorAll(".mode-option").forEach(button => {
  button.addEventListener("click", () => void setMode(button.dataset.mode));
});

frameCountSelect.addEventListener("change", () => {
  const selectedCount = normalizeFrameCount(frameCountSelect.value);
  if (mode === "collab") {
    if (collaborationStage !== "setup") return;
    pendingFrameCount = selectedCount;
    sessionCreationError = "";
    if (!sessionId) {
      frameCount = selectedCount;
      makeFrames();
    }
    render();
    return;
  }

  frameCount = selectedCount;
  pendingFrameCount = selectedCount;
  setSessionTimestamp(new Date().toISOString());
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
  if (exportingStrip) return;
  exportingStrip = true;
  exportButton.disabled = true;
  try {
    const exportMode = mode;
    const exportFrames = frames.map(frame => ({ ...frame }));
    const exportFrameCount = frameCount;
    const exportTimestamp = sessionTimestamp;
    const caption = captionInput.value.trim();
    const includeTimestamp = showTimestampToggle.checked;
    if (document.fonts?.ready) await document.fonts.ready;
    const deviceMemory = navigator.deviceMemory || 4;
    const maxPixels = deviceMemory <= 2 ? 9_000_000 : deviceMemory <= 4 ? 14_000_000 : 20_000_000;
    const layout = calculateExportLayout(
      exportFrameCount,
      exportMode,
      maxPixels,
      includeTimestamp,
      caption.length > 0
    );
    const output = document.createElement("canvas");
    output.width = layout.width;
    output.height = layout.height;
    const ctx = output.getContext("2d");
    if (!ctx) throw new Error("The strip canvas could not be created.");
    ctx.scale(layout.scale, layout.scale);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, layout.width / layout.scale, layout.height / layout.scale);
    ctx.strokeStyle = "#e5e1d9";
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, layout.width / layout.scale - 2, layout.height / layout.scale - 2);

    if (includeTimestamp) {
      ctx.fillStyle = "#77746d";
      ctx.font = '34px "DM Mono", monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        formatSessionTimestamp(exportTimestamp),
        layout.width / layout.scale / 2,
        layout.padding + layout.headerHeight / 2,
        layout.contentWidth
      );
    }

    const frameTop = layout.padding + layout.headerHeight + layout.headerGap;
    for (let i = 0; i < exportFrameCount; i += 1) {
      const y = frameTop + i * (layout.frameHeight + layout.frameGap);
      if (exportMode === "classic") {
        const image = await loadExportImage(exportFrames[i].dataUrl);
        drawExportPhoto(ctx, image, layout.padding, y, layout.contentWidth, layout.frameHeight, exportFrames[i].filter);
        ctx.strokeRect(layout.padding, y, layout.contentWidth, layout.frameHeight);
      } else {
        const participantWidth = layout.contentWidth / 2;
        const photoA = exportFrames[i].participantAPhoto || exportFrames[i].dataA;
        const photoB = exportFrames[i].participantBPhoto || exportFrames[i].dataB;
        if (photoA) {
          const imageA = await loadExportImage(photoA);
          drawExportPhoto(
            ctx,
            imageA,
            layout.padding,
            y,
            participantWidth,
            layout.frameHeight,
            getParticipantImageFilter(exportFrames[i], "A"),
          );
        } else {
          drawMissingCollaborativeHalf(ctx, layout.padding, y, participantWidth, layout.frameHeight);
        }
        if (photoB) {
          const imageB = await loadExportImage(photoB);
          drawExportPhoto(
            ctx,
            imageB,
            layout.padding + participantWidth,
            y,
            participantWidth,
            layout.frameHeight,
            getParticipantImageFilter(exportFrames[i], "B"),
          );
        } else {
          drawMissingCollaborativeHalf(
            ctx,
            layout.padding + participantWidth,
            y,
            participantWidth,
            layout.frameHeight,
          );
        }
        ctx.strokeRect(layout.padding, y, layout.contentWidth, layout.frameHeight);
      }
    }

    if (caption) {
      ctx.fillStyle = "#24231f";
      ctx.font = '42px "DM Serif Display", Georgia, serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const footerTop = frameTop + exportFrameCount * layout.frameHeight +
        (exportFrameCount - 1) * layout.frameGap + layout.footerGap;
      const lines = wrapCaption(ctx, caption, layout.contentWidth - 70, 3);
      const lineHeight = 54;
      const captionHeight = lines.length * lineHeight;
      const firstLineY = footerTop + (layout.footerHeight - captionHeight) / 2 + lineHeight / 2;
      lines.forEach((line, index) => {
        ctx.fillText(line, layout.width / layout.scale / 2, firstLineY + index * lineHeight, layout.contentWidth - 70);
      });
    }

    const blob = await new Promise((resolve, reject) => {
      output.toBlob(
        result => result ? resolve(result) : reject(new Error("The strip image could not be encoded.")),
        "image/jpeg",
        0.96
      );
    });
    if (currentExportUrl) URL.revokeObjectURL(currentExportUrl);
    currentExportBlob = blob;
    currentExportUrl = URL.createObjectURL(blob);
    currentExportFilename = `stillmate-${exportMode}-strip.jpg`;
    await preparePrintImage();
    openPrintDialog();
  } catch (error) {
    captureHint.textContent = `Export failed: ${error.message}`;
  } finally {
    exportingStrip = false;
    exportButton.disabled = !canExportCurrentStrip();
  }
});

async function preparePrintImage() {
  printingStrip.src = currentExportUrl;
  finishedStrip.src = currentExportUrl;
  await Promise.all([printingStrip.decode(), finishedStrip.decode()]);

  const isMobile = window.matchMedia("(max-width: 760px)").matches;
  const maxHeight = isMobile
    ? Math.min(440, Math.max(190, window.innerHeight * (window.innerHeight < 620 ? 0.34 : 0.43)))
    : Math.min(440, Math.max(220, window.innerHeight * 0.48));
  const maxWidth = Math.min(isMobile ? 150 : 170, window.innerWidth * 0.42);
  const scale = Math.min(
    1,
    maxWidth / printingStrip.naturalWidth,
    maxHeight / printingStrip.naturalHeight,
  );
  const width = Math.max(1, Math.round(printingStrip.naturalWidth * scale));
  const height = Math.max(1, Math.round(printingStrip.naturalHeight * scale));
  paperViewport.style.width = `${width}px`;
  paperViewport.style.setProperty("--paper-height", `${height}px`);
  finishedStripWrap.style.width = `${width}px`;
  printDialog.style.setProperty(
    "--fall-distance",
    isMobile ? "40px" : "48px",
  );
}

function openPrintDialog() {
  if (printSequenceActive) return;
  clearPrintAnimation();
  printSequenceActive = true;
  paperFeed.style.transition = "none";
  finishedStripWrap.hidden = true;
  printDialog.classList.remove("is-printing", "is-hanging", "is-falling", "is-ready");
  paperFeed.getBoundingClientRect();
  printStatus.textContent = "Waking up the little photo printer…";
  if (!printDialog.open) printDialog.showModal();

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    paperFeed.style.removeProperty("transition");
    finishPrintAnimation();
    return;
  }

  requestAnimationFrame(() => {
    paperFeed.style.removeProperty("transition");
    requestAnimationFrame(() => {
      if (!printSequenceActive || !printDialog.open) return;
      printDialog.classList.add("is-printing");
      printStatus.textContent = "Your strip is printing…";
    });
  });
}

paperFeed.addEventListener("transitionend", event => {
  if (
    event.target !== paperFeed ||
    event.propertyName !== "transform" ||
    !printSequenceActive ||
    !printDialog.classList.contains("is-printing")
  ) return;

  printDialog.classList.remove("is-printing");
  printDialog.classList.add("is-hanging");
  printStatus.textContent = "The whole strip is ready to drop…";
  printAnimationTimers.push(setTimeout(() => {
    if (!printSequenceActive || !printDialog.open || !printDialog.classList.contains("is-hanging")) return;
    printDialog.classList.remove("is-hanging");
    printDialog.classList.add("is-falling");
    printStatus.textContent = "Your print is landing…";
  }, 180));
});

paperTrack.addEventListener("animationend", event => {
  if (
    event.target === paperTrack &&
    event.animationName === "strip-fall" &&
    printSequenceActive &&
    printDialog.classList.contains("is-falling")
  ) finishPrintAnimation();
});

paperViewport.addEventListener("transitionend", event => {
  if (
    event.target === paperViewport &&
    event.propertyName === "opacity" &&
    printDialog.classList.contains("is-ready") &&
    printDialog.classList.contains("is-falling")
  ) printDialog.classList.remove("is-falling");
});

function finishPrintAnimation() {
  clearPrintAnimation();
  printSequenceActive = false;
  const preserveFallingPosition = printDialog.classList.contains("is-falling");
  printDialog.classList.remove("is-printing", "is-hanging");
  if (!preserveFallingPosition) printDialog.classList.remove("is-falling");
  printDialog.classList.add("is-ready");
  finishedStripWrap.hidden = false;
  printStatus.textContent = "A little memory, ready to keep.";
}

function clearPrintAnimation() {
  printAnimationTimers.forEach(timer => clearTimeout(timer));
  printAnimationTimers = [];
}

function closePrintDialog() {
  clearPrintAnimation();
  printSequenceActive = false;
  if (printDialog.open) printDialog.close();
}

function downloadExportedStrip() {
  if (!currentExportUrl) return;
  const link = document.createElement("a");
  link.download = currentExportFilename;
  link.href = currentExportUrl;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
}

printCloseButton.addEventListener("click", closePrintDialog);
printAgainButton.addEventListener("click", closePrintDialog);
printDialog.addEventListener("cancel", event => {
  event.preventDefault();
  closePrintDialog();
});
downloadStripButton.addEventListener("click", downloadExportedStrip);
shareStripButton.addEventListener("click", async () => {
  if (!currentExportBlob) return;
  try {
    if (typeof File !== "function") {
      printStatus.textContent = "File sharing is not available here. Download your strip instead.";
      return;
    }
    const file = new File([currentExportBlob], currentExportFilename, { type: "image/jpeg" });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: "My Stillmate photo strip" });
    } else {
      printStatus.textContent = "File sharing is not available here. Download your strip instead.";
    }
  } catch (error) {
    if (error.name !== "AbortError") {
      printStatus.textContent = "The strip could not be shared. You can still download it.";
    }
  }
});
printStripButton.addEventListener("click", async () => {
  if (!currentExportUrl) return;
  printStatus.textContent = "Preparing your strip for printing…";
  try {
    await finishedStrip.decode();
  } catch {
    printStatus.textContent = "The strip could not be prepared for printing. Download it instead.";
    return;
  }
  finishPrintAnimation();
  window.print();
});

function drawExportPhoto(ctx, image, x, y, width, height, filter) {
  drawImageWithFilter(ctx, image, x, y, width, height, filter);
}

function drawMissingCollaborativeHalf(ctx, x, y, width, height) {
  ctx.fillStyle = "#dedfd8";
  ctx.fillRect(x, y, width, height);
  ctx.beginPath();
  ctx.arc(x + width / 2, y + height / 2, Math.min(width, height) * 0.1, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,.82)";
  ctx.fill();
}

function wrapCaption(ctx, caption, maxWidth, maxLines) {
  const words = caption.split(/\s+/);
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const clipped = lines.slice(0, maxLines);
  let lastLine = clipped[maxLines - 1];
  while (lastLine && ctx.measureText(`${lastLine}…`).width > maxWidth) {
    lastLine = lastLine.slice(0, -1);
  }
  clipped[maxLines - 1] = `${lastLine.trimEnd()}…`;
  return clipped;
}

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

async function renderFilteredJpeg(src, filter) {
  const image = await loadExportImage(src);
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The photograph processing canvas is unavailable.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  drawImageWithFilter(context, image, 0, 0, canvas.width, canvas.height, filter);
  return encodeJpegCanvas(canvas);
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
render();
sessionLabel.textContent = mode === "classic"
  ? "CLASSIC BOOTH"
  : "TOGETHER, APART";
document.querySelectorAll(".mode-option").forEach(option => {
  const isActive = option.dataset.mode === mode;
  option.classList.toggle("active", isActive);
  option.setAttribute("aria-checked", String(isActive));
});
if (startsInWorkspace && mode === "collab" && sessionId && participantToken) {
  startSessionTimer();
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
    participantASourcePhoto: null,
    participantBSourcePhoto: null,
    participantAPhotoProcessed: false,
    participantBPhotoProcessed: false,
    pendingProcessedA: null,
    pendingProcessedB: null,
    filter: "natural",
    error: null
  }));
  render();
  void loadCollaborativeSession().then(() => subscribeToCollaborativeSession());
} else if (startsInWorkspace) {
  startSessionTimer();
  void startCamera();
}
