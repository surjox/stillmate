const framesEl = document.getElementById("frames");
const photoStripEl = document.getElementById("photoStrip");
const stripColumnEl = document.querySelector(".strip-column");
const videoEl = document.getElementById("cameraVideo");
const canvasEl = document.getElementById("captureCanvas");
const captureButton = document.getElementById("captureButton");
const confirmButton = document.getElementById("confirmButton");
const retakeButton = document.getElementById("retakeButton");
const retryButton = document.getElementById("retryButton");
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

const urlParams = new URLSearchParams(window.location.search);
const sessionId = urlParams.get("session") || `session-${Date.now().toString(36)}`;
participant = urlParams.get("participant") === "B" ? "B" : "A";
mode = urlParams.has("session") ? "collab" : mode;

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
    error: null
  }));
  participantAFrameIndex = 0;
  participantBFrameIndex = 0;
  collabSessionStatus = "participant_a_capturing";
  activeIndex = mode === "collab" && participant === "B" ? -1 : 0;
  if (activeIndex >= 0) {
    frames[activeIndex].state = "active";
    frames[activeIndex].filter = selectedFilter;
  }
  restoreCollabSession();
}

function sessionStorageKey() {
  return `stillmate:${sessionId}`;
}

function saveCollabSession() {
  if (mode !== "collab") return;
  const serializableFrames = frames.map(frame => ({
    participantAPhoto: frame.participantAPhoto,
    participantBPhoto: frame.participantBPhoto,
    filter: frame.filter
  }));
  localStorage.setItem(sessionStorageKey(), JSON.stringify({
    frameCount,
    status: collabSessionStatus,
    participantAFrameIndex,
    participantBFrameIndex,
    frames: serializableFrames
  }));
  try {
    if (window.collabChannel) window.collabChannel.postMessage(sessionStorageKey());
  } catch (_) {}
}

function restoreCollabSession() {
  if (mode !== "collab") return;
  const stored = localStorage.getItem(sessionStorageKey());
  if (!stored) {
    saveCollabSession();
    return;
  }

  try {
    const session = JSON.parse(stored);
    frameCount = Number(session.frameCount) || frameCount;
    frameCountSelect.value = String(frameCount);
    collabSessionStatus = session.status || "participant_a_capturing";
    participantAFrameIndex = Number(session.participantAFrameIndex) || 0;
    participantBFrameIndex = Number(session.participantBFrameIndex) || 0;
    frames = Array.from({ length: frameCount }, (_, index) => ({
      index,
      state: "empty",
      dataUrl: null,
      reviewDataUrl: null,
      dataA: session.frames[index]?.participantAPhoto || null,
      dataB: session.frames[index]?.participantBPhoto || null,
      participantAPhoto: session.frames[index]?.participantAPhoto || null,
      participantBPhoto: session.frames[index]?.participantBPhoto || null,
      filter: session.frames[index]?.filter || "natural",
      error: null
    }));
    configureCollabProgress();
  } catch (_) {
    saveCollabSession();
  }
}

function configureCollabProgress() {
  if (participant === "A") {
    if (collabSessionStatus === "waiting_for_participant_b" ||
        participantAFrameIndex >= frameCount) {
      collabSessionStatus = "waiting_for_participant_b";
      participantAFrameIndex = frameCount;
      activeIndex = -1;
      stopCamera();
      showInvitePanel();
    } else {
      activeIndex = participantAFrameIndex;
      frames[activeIndex].state = "active";
    }
  } else {
    if (collabSessionStatus !== "waiting_for_participant_b" ||
        participantAFrameIndex < frameCount) {
      activeIndex = -1;
      collabSessionStatus = "participant_a_capturing";
      stopCamera();
      captureHint.textContent = "Waiting for Participant A";
      return;
    }
    collabSessionStatus = "participant_b_capturing";
    if (participantBFrameIndex >= frameCount) {
      collabSessionStatus = "completed";
      activeIndex = -1;
      stopCamera();
    } else {
      activeIndex = participantBFrameIndex;
      frames[activeIndex].state = "active";
    }
  }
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
  if (stream) {
    stream.getTracks().forEach(track => track.stop());
    stream = null;
  }
  videoEl.srcObject = null;
  captureButton.disabled = true;
  cameraStatusDot.className = "status-dot";
  cameraStatusText.textContent = "Camera stopped";
}

function showInvitePanel() {
  const url = new URL(window.location.href);
  url.searchParams.set("session", sessionId);
  url.searchParams.set("participant", "B");
  inviteLink.value = url.toString();
  invitePanel.hidden = false;
  captureHint.textContent = "Waiting for Participant B";
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setFrameError("Camera is not supported in this browser.");
    setCameraStatus("error");
    return;
  }

  try {
    setCameraStatus("connecting");
    retryButton.hidden = true;
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    videoEl.srcObject = stream;
    await videoEl.play();
    setCameraStatus("live");
    captureButton.disabled = false;
    captureHint.textContent = "Camera preview is active";
    render();
  } catch (error) {
    setCameraStatus("error");
    captureButton.disabled = true;
    captureHint.textContent = "Camera permission needed";
    setFrameError(error.name === "NotAllowedError"
      ? "Camera access was not allowed."
      : "A camera could not be found.");
  }
}

function setFrameError(message) {
  const frame = frames[activeIndex];
  if (!frame) return;
  frame.state = "error";
  frame.error = message;
  captureButton.disabled = true;
  reviewActions.hidden = true;
  retryButton.hidden = false;
  render();
}

function getActiveFrame() {
  return frames.find(frame => frame.state === "active" || frame.state === "countdown" || frame.state === "review");
}

function makeCameraClone(filter) {
  const clone = videoEl.cloneNode(true);
  clone.hidden = false;
  clone.muted = true;
  clone.className = `camera-preview filter-${filter}`;
  clone.srcObject = videoEl.srcObject;
  clone.play().catch(() => {});
  return clone;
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
        frameEl.appendChild(makeCameraClone(frame.filter));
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
}

function makeImage(src, alt, filter, className) {
  const img = document.createElement("img");
  img.src = src;
  img.alt = alt;
  img.className = `${className} filter-${filter}`;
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
      left.appendChild(makeCameraClone(frame.filter));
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
      right.appendChild(makeCameraClone(frame.filter));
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
  const completedCount = frames.filter(item => item.state === "completed").length;
  frameStatus.textContent = activeIndex >= 0 ? `FRAME ${activeIndex + 1} OF ${frameCount}` : "STRIP COMPLETE";
  stepCount.textContent = `${String(activeIndex >= 0 ? activeIndex + 1 : frameCount).padStart(2, "0")} / ${String(frameCount).padStart(2, "0")}`;

  if (frame?.state === "review") {
    captureButton.disabled = true;
    reviewActions.hidden = false;
  } else if (frame?.state === "error") {
    captureButton.disabled = true;
    reviewActions.hidden = true;
  } else if (frame?.state === "active") {
    captureButton.disabled = !stream;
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
  if (!stream || frames[activeIndex]?.state !== "active") return;
  const frame = frames[activeIndex];
  frame.state = "countdown";
  captureButton.disabled = true;
  let count = 3;
  render();

  const countdown = () => {
    const overlay = document.getElementById("countdownOverlay");
    if (overlay) {
      overlay.textContent = count;
      overlay.style.animation = "none";
      void overlay.offsetWidth;
      overlay.style.animation = "";
    }
    if (count === 0) {
      clearInterval(countdownTimer);
      capturePhoto();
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

function drawPlaceholder(ctx, x, y, width, height) {
  ctx.fillStyle = "#d7dad1";
  ctx.fillRect(x, y, width, height);
  ctx.beginPath();
  ctx.arc(x + width / 2, y + height * 0.42, width * 0.07, 0, Math.PI * 2);
  ctx.fillStyle = "#eceee8";
  ctx.fill();
  ctx.fillStyle = "#8e8b82";
  ctx.font = "16px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("WAITING", x + width / 2, y + height * 0.68);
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

function capturePhoto() {
  const frame = frames[activeIndex];
  if (!frame || frame.state !== "countdown") return;

  try {
    const ctx = canvasEl.getContext("2d");
    if (mode === "classic") {
      canvasEl.width = 600;
      canvasEl.height = 600;
      drawCoverVideo(ctx, videoEl, 0, 0, 600, 600);
    } else {
      canvasEl.width = 600;
      canvasEl.height = 300;
      ctx.fillStyle = "#dedfd8";
      ctx.fillRect(0, 0, 600, 300);
      if (participant === "A") {
        drawCoverVideo(ctx, videoEl, 0, 0, 300, 300);
        drawPlaceholder(ctx, 300, 0, 300, 300);
        applyFilterToCanvasRegion(ctx, selectedFilter, 0, 0, 300, 300);
      } else {
        if (frame.participantAPhoto || frame.dataA) {
          const image = new Image();
          image.onload = () => {
            drawCoverImage(ctx, image, 0, 0, 300, 300);
            drawCoverVideo(ctx, videoEl, 300, 0, 300, 300);
            applyFilterToCanvasRegion(ctx, selectedFilter, 300, 0, 300, 300);
            finishCollaborativeCapture();
          };
          image.src = frame.participantAPhoto || frame.dataA;
          return;
        }
        drawPlaceholder(ctx, 0, 0, 300, 300);
        drawCoverVideo(ctx, videoEl, 300, 0, 300, 300);
        applyFilterToCanvasRegion(ctx, selectedFilter, 300, 0, 300, 300);
      }
    }

    if (mode === "classic") {
      applyFilterToCanvas(ctx, selectedFilter);
      finishClassicCapture();
    }
    else finishCollaborativeCapture();
  } catch (_) {
    setFrameError("The photograph could not be captured.");
  }

  function finishClassicCapture() {
    frame.reviewDataUrl = canvasEl.toDataURL("image/jpeg", 0.92);
    frame.filter = selectedFilter;
    frame.state = "review";
    captureHint.textContent = "Review your photograph";
    render();
  }

  function finishCollaborativeCapture() {
    frame.reviewDataUrl = canvasEl.toDataURL("image/jpeg", 0.92);
    if (participant === "A") {
      const squareCanvas = document.createElement("canvas");
      squareCanvas.width = 300;
      squareCanvas.height = 300;
      squareCanvas.getContext("2d").drawImage(canvasEl, 0, 0, 300, 300, 0, 0, 300, 300);
      frame.pendingA = squareCanvas.toDataURL("image/jpeg", 0.92);
    } else {
      const squareCanvas = document.createElement("canvas");
      squareCanvas.width = 300;
      squareCanvas.height = 300;
      squareCanvas.getContext("2d").drawImage(canvasEl, 300, 0, 300, 300, 0, 0, 300, 300);
      frame.pendingB = squareCanvas.toDataURL("image/jpeg", 0.92);
    }
    frame.filter = selectedFilter;
    frame.state = "review";
    captureHint.textContent = `Review Participant ${participant}'s photograph`;
    render();
  }
}

function drawCoverImage(ctx, source, x, y, width, height) {
  const scale = Math.max(width / source.width, height / source.height);
  const renderedWidth = source.width * scale;
  const renderedHeight = source.height * scale;
  ctx.drawImage(source, x - (renderedWidth - width) / 2, y - (renderedHeight - height) / 2, renderedWidth, renderedHeight);
}

confirmButton.addEventListener("click", () => {
  const frame = frames[activeIndex];
  if (!frame || frame.state !== "review") return;

  if (mode === "classic") {
    frame.dataUrl = frame.reviewDataUrl;
    frame.state = "completed";
    frame.filter = selectedFilter;
    advanceToNextFrame();
  } else {
    if (participant === "A") {
      frame.dataA = frame.pendingA;
      frame.participantAPhoto = frame.pendingA;
      frame.state = "empty";
      participantAFrameIndex += 1;

      if (participantAFrameIndex >= frameCount) {
        collabSessionStatus = "waiting_for_participant_b";
        activeIndex = -1;
        stopCamera();
        showInvitePanel();
        saveCollabSession();
      } else {
        activeIndex = participantAFrameIndex;
        frames[activeIndex].state = "active";
        frames[activeIndex].filter = selectedFilter;
        captureHint.textContent = "Camera preview is active";
        saveCollabSession();
      }
    } else {
      frame.dataB = frame.pendingB;
      frame.participantBPhoto = frame.pendingB;
      frame.state = "empty";
      participantBFrameIndex += 1;

      if (participantBFrameIndex >= frameCount) {
        collabSessionStatus = "completed";
        activeIndex = -1;
        stopCamera();
        captureHint.textContent = "Strip complete";
      } else {
        activeIndex = participantBFrameIndex;
        frames[activeIndex].state = "active";
        frames[activeIndex].filter = selectedFilter;
        captureHint.textContent = "Camera preview is active";
      }
      saveCollabSession();
    }
    exportButton.disabled = frames.some(item =>
      !(item.participantAPhoto && item.participantBPhoto));
  }
  render();
});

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
  if (!frame) return;
  frame.reviewDataUrl = null;
  frame.state = "active";
  captureHint.textContent = "Camera preview is active";
  captureButton.disabled = !stream;
  render();
});

captureButton.addEventListener("click", beginCountdown);
retryButton.addEventListener("click", startCamera);

document.querySelectorAll(".filter-button").forEach(button => {
  button.addEventListener("click", () => {
    selectedFilter = button.dataset.filter;
    const active = getActiveFrame();
    if (active) active.filter = selectedFilter;
    render();
  });
});

document.querySelectorAll(".mode-option").forEach(button => {
  button.addEventListener("click", () => {
    mode = button.dataset.mode;
    document.querySelectorAll(".mode-option").forEach(option => {
      const isActive = option === button;
      option.classList.toggle("active", isActive);
      option.setAttribute("aria-checked", String(isActive));
    });
    sessionLabel.textContent = mode === "classic" ? "CLASSIC BOOTH" : "TOGETHER, APART";
    if (mode === "collab") {
      participant = "A";
      collabSessionStatus = "participant_a_capturing";
    }
    makeFrames();
    render();
  });
});

frameCountSelect.addEventListener("change", () => {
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

  for (let i = 0; i < frameCount; i += 1) {
    await new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        ctx.drawImage(img, 0, 82 + i * (frameHeight + 14), frameWidth, frameHeight);
        resolve();
      };
      img.src = frames[i].dataUrl;
    });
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

copyInviteButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(inviteLink.value);
    copyInviteButton.textContent = "Link copied";
  } catch (_) {
    inviteLink.select();
  }
});

try {
  window.collabChannel = new BroadcastChannel(`stillmate:${sessionId}`);
  window.collabChannel.addEventListener("message", () => {
    if (mode !== "collab") return;
    restoreCollabSession();
    render();
  });
} catch (_) {}

window.addEventListener("storage", event => {
  if (event.key === sessionStorageKey() && mode === "collab") {
    restoreCollabSession();
    render();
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
if (mode !== "collab" || activeIndex >= 0) startCamera();
