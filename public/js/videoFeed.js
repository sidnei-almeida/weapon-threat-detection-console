window.VideoFeed = (() => {
  let stream = null;
  let isRecording = false;
  let mediaRecorder = null;
  let recordedChunks = [];
  let captureRafId = null;
  let captureWorker = null;
  let workerReady = false;
  let workerCapturePending = false;
  let useCaptureWorker = false;
  let lastCaptureTime = 0;
  let safeCaptureIntervalMs = 0;
  let inferenceSmoothMs = 0;
  const DEFAULT_INFERENCE_FPS = 12;
  const MIN_INFERENCE_FPS = 1;
  const MAX_INFERENCE_FPS = 60;
  const MIN_FRAME_INTERVAL_MS = 16; /* ~60 FPS ceiling */

  function resolveFrameIntervalMs() {
    const raw = window.__THREATVISION_INFERENCE_FPS__;
    const fps = Number.parseFloat(raw);
    const target = Number.isFinite(fps)
      ? Math.min(MAX_INFERENCE_FPS, Math.max(MIN_INFERENCE_FPS, fps))
      : DEFAULT_INFERENCE_FPS;
    return Math.max(MIN_FRAME_INTERVAL_MS, Math.round(1000 / target));
  }

  let frameIntervalMs = resolveFrameIntervalMs();
  const MAX_CAPTURE_WIDTH = 640;
  const JPEG_QUALITY = 0.72;

  let analyzeInFlight = false;
  let analyzePending = false;
  let captureCanvas = null;
  let captureCtx = null;
  let framesAnalyzed = 0;

  /* The overlay renders on its own rAF loop, decoupled from inference, so
     boxes interpolate at display rate instead of jumping once per result. */
  let overlayRafId = null;
  let lastOverlayTs = 0;
  let overlayDirty = false;
  let overlaySizeDirty = true;
  let highRiskHudVisible = false;
  let inferenceBadge = null;
  let videoFrameCallbackId = null;
  let useVideoFrameCallback = false;
  let inferenceFps = 0;

  let cameras = [];
  let camerasReadyPromise = null;
  let selectedCamera = null;
  let isVideoFeedActive = false;
  let isDropdownOpen = false;

  let startCameraBtn;
  let liveVideo;
  let staticFrame;
  let videoPlaceholder;
  let detectionCanvas;
  let highRiskBadge;
  let recordBtn;
  let playPauseBtn;
  let frameStepBtn;
  let screenshotBtn;
  let frameFileInput;
  let zoomSelect;
  let zoomSelectWrap;
  let zoomSelectDropdown;
  let isZoomDropdownOpen = false;
  let videoWrapper;
  let cctvFeedLayer;
  let cameraSelector;
  let cameraDropdown;
  let cameraDropdownList;
  let cameraNameEl;
  let isPaused = false;

  let resizeObserver = null;

  const ICONS = {
    play: '<svg class="icon-svg btn-start-camera-icon" width="10" height="10" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
    stop: '<svg class="icon-svg btn-start-camera-icon" width="10" height="10" viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>',
    controlPlay: '<svg class="icon-svg" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
    controlPause: '<svg class="icon-svg" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
  };

  function updatePlayPauseIcon() {
    if (!playPauseBtn) return;
    playPauseBtn.innerHTML = isPaused ? ICONS.controlPlay : ICONS.controlPause;
    playPauseBtn.classList.toggle('active', isPaused);
  }

  function resetPlayPauseState() {
    isPaused = false;
    if (liveVideo && (stream || isVideoFeedActive)) {
      liveVideo.play().catch(() => {});
    }
    updatePlayPauseIcon();
  }

  function togglePlayPause() {
    if (!stream && !isVideoFeedActive) {
      alert('Inicie o feed antes de usar play/pause.');
      return;
    }

    if (liveVideo.paused) {
      liveVideo.play();
      isPaused = false;
    } else {
      liveVideo.pause();
      isPaused = true;
    }

    updatePlayPauseIcon();
  }

  async function stepFrame() {
    if ((stream || isVideoFeedActive) && liveVideo.videoWidth) {
      if (isVideoFeedActive && !stream) {
        liveVideo.currentTime = Math.min(
          liveVideo.currentTime + 0.5,
          liveVideo.duration || liveVideo.currentTime + 0.5,
        );
        await new Promise((resolve) => {
          liveVideo.addEventListener('seeked', resolve, { once: true });
        });
      }
      await captureAndAnalyzeFrame();
      return;
    }

    frameFileInput.click();
  }

  function setCameraSourceStatus(isLive) {
    const statusEl = document.getElementById('cameraStatus');
    const statusTextEl = document.getElementById('cameraStatusText');
    const signalBarsEl = document.getElementById('cameraSignalBars');

    if (!statusEl || !statusTextEl) return;

    statusEl.classList.toggle('is-live', isLive);
    statusEl.classList.toggle('is-offline', !isLive);
    statusTextEl.textContent = isLive ? 'Live' : 'Offline';
    signalBarsEl?.classList.toggle('is-strong', isLive);
  }

  function setCameraButtonState(isRunning) {
    setCameraSourceStatus(isRunning);

    if (isRunning) {
      startCameraBtn.innerHTML = `${ICONS.stop} Stop Feed`;
      startCameraBtn.classList.add('parar-feed-btn');
      startCameraBtn.classList.remove('iniciar-feed-btn');
      startCameraBtn.dataset.action = 'stop-feed';
      startCameraBtn.onclick = stopCamera;
      return;
    }

    startCameraBtn.innerHTML = `${ICONS.play} Start Feed`;
    startCameraBtn.classList.add('iniciar-feed-btn');
    startCameraBtn.classList.remove('parar-feed-btn');
    startCameraBtn.dataset.action = 'start-feed';
    startCameraBtn.onclick = startCamera;
  }

  function updateCameraUiFields(camera) {
    if (!camera) return;

    if (cameraNameEl) cameraNameEl.textContent = camera.name;

    const camNumberEl = document.getElementById('camNumber');
    if (camNumberEl) camNumberEl.textContent = camera.number;

    const uploadCameraId = document.getElementById('uploadCameraId');
    if (uploadCameraId) uploadCameraId.value = camera.id;

    const uploadZone = document.getElementById('uploadZone');
    if (uploadZone) uploadZone.value = camera.zone;
  }

  function updateCameraCounts() {
    const total = cameras.length;
    const online = isVideoFeedActive || Boolean(stream) ? 1 : 0;

    const camerasOnlineNum = document.getElementById('camerasOnlineNum');
    const camerasOnlineTotal = document.getElementById('camerasOnlineTotal');
    const statusCameraTotal = document.getElementById('statusCameraTotal');

    if (camerasOnlineNum) camerasOnlineNum.textContent = String(online);
    if (camerasOnlineTotal) camerasOnlineTotal.textContent = String(total);
    if (statusCameraTotal) statusCameraTotal.textContent = String(total);

    if (window.Dashboard?.syncStatusIndicator) {
      window.Dashboard.syncStatusIndicator();
    }
  }

  function renderCameraDropdown() {
    if (!cameraDropdownList) return;

    cameraDropdownList.innerHTML = '';

    if (cameras.length === 0) {
      cameraDropdownList.innerHTML = '<li class="camera-dropdown-empty">No videos in /videos</li>';
      if (cameraNameEl) cameraNameEl.textContent = 'No cameras available';
      updateCameraCounts();
      return;
    }

    cameras.forEach((camera) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'camera-dropdown-item';
      button.setAttribute('role', 'option');
      button.dataset.cameraId = camera.id;

      if (selectedCamera?.id === camera.id) {
        button.classList.add('is-active');
        button.setAttribute('aria-selected', 'true');
      }

      button.innerHTML = `
        <span class="camera-dropdown-item-name">${camera.name}</span>
        <span class="camera-dropdown-item-meta">${camera.filename}</span>
      `;

      button.addEventListener('click', (event) => {
        event.stopPropagation();
        selectCamera(camera.id, true);
        closeCameraDropdown();
      });

      item.appendChild(button);
      cameraDropdownList.appendChild(item);
    });

    updateCameraCounts();
  }

  function openCameraDropdown() {
    if (!cameraDropdown || cameras.length === 0) return;
    setZoomDropdownOpen(false);
    isDropdownOpen = true;
    cameraDropdown.hidden = false;
    cameraSelector?.classList.add('is-open');
    cameraSelector?.setAttribute('aria-expanded', 'true');
  }

  function closeCameraDropdown() {
    if (!cameraDropdown) return;
    isDropdownOpen = false;
    cameraDropdown.hidden = true;
    cameraSelector?.classList.remove('is-open');
    cameraSelector?.setAttribute('aria-expanded', 'false');
  }

  function toggleCameraDropdown() {
    if (isDropdownOpen) {
      closeCameraDropdown();
      return;
    }
    openCameraDropdown();
  }

  async function loadCameras() {
    try {
      let data = null;

      const staticResponse = await fetch('/cameras.json', { cache: 'no-store' });
      if (staticResponse.ok) {
        data = await staticResponse.json();
      }

      if (!data?.cameras?.length) {
        const response = await fetch('/api/cameras');
        if (!response.ok) throw new Error('Failed to load cameras');
        data = await response.json();
      }

      cameras = data.cameras || [];
      renderCameraDropdown();

      if (cameras.length > 0) {
        selectCamera(cameras[0].id, false);
      } else if (cameraNameEl) {
        cameraNameEl.textContent = 'No cameras available';
      }
    } catch (error) {
      console.error('Camera load failed:', error.message);
      if (cameraNameEl) cameraNameEl.textContent = 'Error loading cameras';
    }
  }

  async function selectCamera(cameraId, restartFeed) {
    const camera = cameras.find((item) => item.id === cameraId);
    if (!camera) return;

    const wasActive = isVideoFeedActive || Boolean(stream);
    if (selectedCamera?.id !== camera.id) window.Dashboard?.resetThreatScene?.();
    selectedCamera = camera;
    updateCameraUiFields(camera);
    renderCameraDropdown();

    if (restartFeed && wasActive) {
      stopCamera();
      await startCamera();
    }
  }

  function setZoomDropdownOpen(open) {
    if (!zoomSelect || !zoomSelectDropdown) return;
    if (open) closeCameraDropdown();
    isZoomDropdownOpen = open;
    zoomSelectDropdown.hidden = !open;
    zoomSelect.classList.toggle('is-open', open);
    zoomSelect.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function applyZoom(scale) {
    const label = document.getElementById('zoomSelectLabel');
    if (label) label.textContent = `${scale}x`;

    zoomSelectDropdown?.querySelectorAll('.tn-select-option').forEach((btn) => {
      const active = btn.dataset.value === scale;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    if (cctvFeedLayer) {
      cctvFeedLayer.style.transform = `scale(${scale})`;
      cctvFeedLayer.style.transformOrigin = 'center center';
    }
    redrawBoundingBoxes();
  }

  function initZoomSelect() {
    zoomSelect = document.getElementById('zoomSelect');
    zoomSelectWrap = document.getElementById('zoomSelectWrap');
    zoomSelectDropdown = document.getElementById('zoomSelectDropdown');

    zoomSelect?.addEventListener('click', (event) => {
      event.stopPropagation();
      setZoomDropdownOpen(!isZoomDropdownOpen);
    });

    zoomSelect?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        setZoomDropdownOpen(!isZoomDropdownOpen);
      }
      if (event.key === 'Escape') {
        setZoomDropdownOpen(false);
      }
    });

    zoomSelectDropdown?.querySelectorAll('.tn-select-option').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        applyZoom(btn.dataset.value);
        setZoomDropdownOpen(false);
      });
    });

    document.addEventListener('click', (event) => {
      if (!event.target.closest('#zoomSelectWrap')) {
        setZoomDropdownOpen(false);
      }
    });
  }

  function initCameraSelector() {
    cameraSelector = document.getElementById('cameraSelector');
    cameraDropdown = document.getElementById('cameraDropdown');
    cameraDropdownList = document.getElementById('cameraDropdownList');
    cameraNameEl = document.getElementById('cameraName');

    cameraSelector?.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleCameraDropdown();
    });

    cameraSelector?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggleCameraDropdown();
      }
      if (event.key === 'Escape') {
        closeCameraDropdown();
      }
    });

    document.addEventListener('click', (event) => {
      if (!event.target.closest('.camera-selector-wrap')) {
        closeCameraDropdown();
      }
    });
  }

  function init() {
    frameIntervalMs = resolveFrameIntervalMs();
    safeCaptureIntervalMs = frameIntervalMs;

    startCameraBtn = document.getElementById('startCameraBtn');
    liveVideo = document.getElementById('liveVideo');
    staticFrame = document.getElementById('staticFrame');
    videoPlaceholder = document.getElementById('videoPlaceholder');
    detectionCanvas = document.getElementById('detectionCanvas');
    highRiskBadge = document.getElementById('highRiskBadge');
    recordBtn = document.getElementById('recordBtn');
    playPauseBtn = document.getElementById('playPauseBtn');
    frameStepBtn = document.getElementById('frameStepBtn');
    screenshotBtn = document.getElementById('screenshotBtn');
    frameFileInput = document.getElementById('frameFileInput');
    zoomSelect = document.getElementById('zoomSelect');
    videoWrapper = document.getElementById('videoWrapper');
    cctvFeedLayer = document.getElementById('cctvFeedLayer');

    initCameraSelector();
    initZoomSelect();
    camerasReadyPromise = loadCameras();

    startCameraBtn.onclick = startCamera;
    recordBtn.onclick = toggleRecording;
    playPauseBtn.onclick = togglePlayPause;
    frameStepBtn.onclick = stepFrame;
    screenshotBtn.onclick = takeScreenshot;
    frameFileInput.onchange = handleFileUpload;
    updatePlayPauseIcon();

    initBoundingBoxObservers();
  }

  function getActiveMediaElement() {
    if (liveVideo?.style.display !== 'none' && liveVideo.videoWidth) return liveVideo;
    if (staticFrame?.style.display !== 'none' && staticFrame.naturalWidth) return staticFrame;
    return null;
  }

  /*
   * Measuring the media element forces a layout flush. The overlay loop runs
   * every animation frame, so the measurement is cached and only refreshed
   * when something actually resized (ResizeObserver / zoom / fullscreen).
   */
  function syncCanvasSize() {
    const mediaEl = getActiveMediaElement();
    if (!detectionCanvas || !mediaEl) return false;

    if (!overlaySizeDirty && detectionCanvas.width > 0 && detectionCanvas.height > 0) {
      return true;
    }

    const rect = mediaEl.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);

    if (width === 0 || height === 0) return false;

    if (detectionCanvas.width !== width || detectionCanvas.height !== height) {
      detectionCanvas.width = width;
      detectionCanvas.height = height;
    }

    overlaySizeDirty = false;
    return true;
  }

  function invalidateOverlaySize() {
    overlaySizeDirty = true;
  }

  function getContainRenderRect(mediaEl, canvasW, canvasH) {
    const intrinsicW = mediaEl.videoWidth || mediaEl.naturalWidth || canvasW;
    const intrinsicH = mediaEl.videoHeight || mediaEl.naturalHeight || canvasH;
    const videoAspect = intrinsicW / intrinsicH;
    const canvasAspect = canvasW / canvasH;

    let renderW;
    let renderH;
    let offsetX;
    let offsetY;

    if (videoAspect > canvasAspect) {
      renderW = canvasW;
      renderH = canvasW / videoAspect;
      offsetX = 0;
      offsetY = (canvasH - renderH) / 2;
    } else {
      renderH = canvasH;
      renderW = canvasH * videoAspect;
      offsetX = (canvasW - renderW) / 2;
      offsetY = 0;
    }

    return { offsetX, offsetY, renderW, renderH };
  }

  function getDetectionColor(detection) {
    if (detection.objectClass === 'Person with Mask') return '#a855f7';
    if (detection.objectClass === 'Weapon: Knife') return '#f97316';
    if (detection.objectClass?.startsWith('Weapon:')) return '#dc2626';

    const confidence = detection.confidence ?? 0;
    if (confidence >= 0.7) return '#EF4444';
    if (confidence >= 0.4) return '#F59E0B';
    return '#6B7280';
  }

  function drawCornerAccents(ctx, box, color) {
    const arm = 10;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;

    const corners = [
      [box.x, box.y, arm, 0, 0, arm],
      [box.x + box.w, box.y, -arm, 0, 0, arm],
      [box.x, box.y + box.h, arm, 0, 0, -arm],
      [box.x + box.w, box.y + box.h, -arm, 0, 0, -arm],
    ];

    corners.forEach(([cx, cy, dx1, dy1, dx2, dy2]) => {
      ctx.beginPath();
      ctx.moveTo(cx + dx1, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy2);
      ctx.stroke();
    });
  }

  /* Geometry changed (resize / zoom / fullscreen). Tracks are stored in
     normalized coordinates, so one more painted frame is all it takes. */
  function redrawBoundingBoxes() {
    invalidateOverlaySize();
    if (window.DetectionTracks.isEmpty()) return;
    overlayDirty = true;
    startOverlayLoop();
  }

  function initBoundingBoxObservers() {
    if (typeof ResizeObserver === 'undefined') return;

    resizeObserver = new ResizeObserver(() => {
      redrawBoundingBoxes();
    });

    if (liveVideo) resizeObserver.observe(liveVideo);
    if (staticFrame) resizeObserver.observe(staticFrame);
    if (cctvFeedLayer) resizeObserver.observe(cctvFeedLayer);
    if (videoWrapper) resizeObserver.observe(videoWrapper);

    document.addEventListener('fullscreenchange', () => {
      requestAnimationFrame(() => {
        redrawBoundingBoxes();
      });
    });
  }

  async function startCamera() {
    if (stream || isVideoFeedActive) {
      stopCamera();
      return;
    }

    if (!selectedCamera) {
      alert('Select a camera (video) from the list.');
      return;
    }

    await startVideoFeed(selectedCamera);
  }

  function setCctvMode(active) {
    videoWrapper?.classList.toggle('is-cctv-active', active);

    const overlay = document.getElementById('cctv-overlay');
    if (overlay) overlay.hidden = !active;

    if (active) {
      window.CctvOverlay?.start();
    } else {
      window.CctvOverlay?.stop();
    }
  }

  async function startVideoFeed(camera, { silent = false } = {}) {
    try {
      liveVideo.srcObject = null;
      liveVideo.src = camera.videoUrl;
      liveVideo.loop = true;
      liveVideo.muted = true;
      liveVideo.playsInline = true;

      staticFrame.style.display = 'none';
      liveVideo.style.display = 'block';
      videoPlaceholder.style.display = 'none';
      setCctvMode(true);

      applyZoom('1.0');

      await liveVideo.play();

      isVideoFeedActive = true;
      setCameraButtonState(true);
      resetPlayPauseState();
      updateCameraCounts();

      startCaptureLoop();
      inferenceSmoothMs = 0;
      inferenceFps = 0;
      framesAnalyzed = 0;
      await captureAndAnalyzeFrame();
      return true;
    } catch (error) {
      isVideoFeedActive = false;
      liveVideo.style.display = 'none';
      videoPlaceholder.style.display = 'flex';
      setCctvMode(false);
      setCameraButtonState(false);

      /* An autostart that the browser blocks is not an error worth interrupting
         anyone over — the placeholder and Start Feed button are still there. */
      if (silent) {
        console.warn('Autostart skipped:', error.message);
        return false;
      }

      alert(`Could not play video: ${error.message}`);
      return false;
    }
  }

  /*
   * Opens the first camera as soon as the console boots, so the operator lands
   * on a live feed instead of an empty placeholder.
   */
  async function autoStart() {
    if (camerasReadyPromise) await camerasReadyPromise;

    if (isVideoFeedActive || stream) return false;
    if (!selectedCamera) return false;

    return startVideoFeed(selectedCamera, { silent: true });
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }

    stopCaptureLoop();
    terminateCaptureWorker();

    if (isVideoFeedActive) {
      liveVideo.pause();
      liveVideo.removeAttribute('src');
      liveVideo.load();
      isVideoFeedActive = false;
    }

    analyzeInFlight = false;
    analyzePending = false;
    workerCapturePending = false;
    inferenceSmoothMs = 0;
    inferenceFps = 0;
    framesAnalyzed = 0;

    liveVideo.style.display = 'none';
    staticFrame.style.display = 'none';
    videoPlaceholder.style.display = 'flex';
    setCctvMode(false);
    setCameraButtonState(false);
    resetPlayPauseState();
    clearDetections();
    updateCameraCounts();
  }

  function getCaptureDimensions() {
    const sourceWidth = liveVideo.videoWidth;
    const sourceHeight = liveVideo.videoHeight;
    const scale = Math.min(1, MAX_CAPTURE_WIDTH / sourceWidth);
    return {
      targetWidth: Math.round(sourceWidth * scale),
      targetHeight: Math.round(sourceHeight * scale),
    };
  }

  function getCameraContext() {
    return {
      cameraId: selectedCamera?.id || 'CAM-01',
      zone: selectedCamera?.zone || 'Unknown Zone',
    };
  }

  function supportsCaptureWorker() {
    return typeof Worker !== 'undefined' && typeof createImageBitmap === 'function';
  }

  function initCaptureWorker() {
    if (!supportsCaptureWorker() || captureWorker) return;

    try {
      captureWorker = new Worker('/capture.worker.js');
      captureWorker.onmessage = handleCaptureWorkerMessage;
      captureWorker.onerror = (error) => {
        console.warn('Capture worker error — using main-thread fallback:', error.message);
        useCaptureWorker = false;
        workerCapturePending = false;
      };
      captureWorker.postMessage({ type: 'init' });
    } catch (error) {
      console.warn('Capture worker unavailable — using main-thread fallback:', error.message);
      useCaptureWorker = false;
      captureWorker = null;
    }
  }

  function terminateCaptureWorker() {
    if (captureWorker) {
      captureWorker.terminate();
      captureWorker = null;
    }
    workerReady = false;
    useCaptureWorker = false;
    workerCapturePending = false;
  }

  function startCaptureLoop() {
    stopCaptureLoop();
    initCaptureWorker();
    invalidateOverlaySize();
    safeCaptureIntervalMs = frameIntervalMs;
    lastCaptureTime = 0;

    /* requestVideoFrameCallback fires once per *decoded* video frame, so we
       never re-analyze the same frame twice and never wake up for nothing. */
    useVideoFrameCallback = typeof liveVideo?.requestVideoFrameCallback === 'function';

    if (useVideoFrameCallback) {
      videoFrameCallbackId = liveVideo.requestVideoFrameCallback(videoFrameLoop);
      return;
    }

    captureRafId = requestAnimationFrame(captureLoop);
  }

  function stopCaptureLoop() {
    if (captureRafId) {
      cancelAnimationFrame(captureRafId);
      captureRafId = null;
    }

    if (videoFrameCallbackId && liveVideo?.cancelVideoFrameCallback) {
      liveVideo.cancelVideoFrameCallback(videoFrameCallbackId);
    }
    videoFrameCallbackId = null;
    useVideoFrameCallback = false;
  }

  function shouldCaptureNow(timestamp) {
    if (!isVideoFeedActive || isPaused) return false;
    if (timestamp - lastCaptureTime < safeCaptureIntervalMs) return false;
    if (workerCapturePending || analyzeInFlight) return false;
    return Boolean(liveVideo && liveVideo.readyState >= 2 && liveVideo.videoWidth);
  }

  function videoFrameLoop(timestamp) {
    videoFrameCallbackId = liveVideo.requestVideoFrameCallback(videoFrameLoop);

    if (!shouldCaptureNow(timestamp)) return;

    lastCaptureTime = timestamp;
    scheduleFrameCapture();
  }

  function captureLoop(timestamp) {
    captureRafId = requestAnimationFrame(captureLoop);

    if (!shouldCaptureNow(timestamp)) return;

    lastCaptureTime = timestamp;
    scheduleFrameCapture();
  }

  async function createVideoBitmap(targetWidth, targetHeight) {
    try {
      return await createImageBitmap(liveVideo, {
        resizeWidth: targetWidth,
        resizeHeight: targetHeight,
        resizeQuality: 'low',
      });
    } catch {
      return createImageBitmap(liveVideo);
    }
  }

  async function scheduleFrameCapture() {
    const { targetWidth, targetHeight } = getCaptureDimensions();

    if (window.YoloClient?.isActive()) {
      try {
        workerCapturePending = true;
        const bitmap = await createVideoBitmap(targetWidth, targetHeight);
        workerCapturePending = false;
        await runInferenceFromBitmap(bitmap, bitmap.width, bitmap.height);
      } catch (error) {
        workerCapturePending = false;
        console.error('Frame capture failed:', error.message);
      }
      return;
    }

    if (useCaptureWorker && captureWorker && workerReady) {
      try {
        workerCapturePending = true;
        const bitmap = await createVideoBitmap(targetWidth, targetHeight);
        captureWorker.postMessage(
          {
            type: 'capture',
            bitmap,
            width: bitmap.width,
            height: bitmap.height,
            output: 'blob',
            quality: JPEG_QUALITY,
            format: 'image/jpeg',
          },
          [bitmap],
        );
      } catch (error) {
        workerCapturePending = false;
        console.error('Frame capture failed:', error.message);
      }
      return;
    }

    await captureAndAnalyzeFrameMainThread();
  }

  function handleCaptureWorkerMessage(event) {
    const { type } = event.data;

    if (type === 'ready') {
      workerReady = true;
      useCaptureWorker = true;
      return;
    }

    if (type === 'unsupported' || type === 'error') {
      console.warn('Capture worker fallback:', event.data.message || type);
      useCaptureWorker = false;
      workerCapturePending = false;
      return;
    }

    workerCapturePending = false;

    if (type === 'frame-blob') {
      runInferenceFromBlob(event.data.buffer, event.data.width, event.data.height);
      return;
    }
  }

  function finishAnalyzeCycle(startedAt) {
    const elapsed = performance.now() - startedAt;
    inferenceSmoothMs = inferenceSmoothMs * 0.8 + elapsed * 0.2;
    /* Backpressure: never queue frames faster than the pipeline drains them,
       otherwise latency grows without bound and the overlay lags the video. */
    safeCaptureIntervalMs = Math.max(frameIntervalMs, Math.round(inferenceSmoothMs));
    window.DetectionTracks.setResultInterval(safeCaptureIntervalMs);
    inferenceFps = inferenceSmoothMs > 0
      ? Math.min(99, Math.round(1000 / Math.max(inferenceSmoothMs, safeCaptureIntervalMs)))
      : 0;
    updateInferenceBadge();
    analyzeInFlight = false;

    if (analyzePending) {
      analyzePending = false;
      lastCaptureTime = 0;
    }
  }

  function deliverDetections(data, targetWidth, targetHeight) {
    if (window.Dashboard) {
      window.Dashboard.handleDetections({
        ...data,
        imageWidth: targetWidth,
        imageHeight: targetHeight,
      });
    }
  }

  async function runInferenceFromBlob(buffer, targetWidth, targetHeight) {
    if (analyzeInFlight) {
      analyzePending = true;
      return;
    }

    analyzeInFlight = true;
    const startedAt = performance.now();
    const { cameraId, zone } = getCameraContext();

    try {
      const blob = new Blob([buffer], { type: 'image/jpeg' });
      const formData = new FormData();
      formData.append('image', blob, 'frame.jpg');
      formData.append('cameraId', cameraId);
      formData.append('zone', zone);

      const response = await fetch('/api/analyze', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('Frame analysis failed:', response.status, errorText);
        return;
      }

      const data = await response.json();
      framesAnalyzed += 1;
      deliverDetections(data, targetWidth, targetHeight);
    } catch (error) {
      console.error('Frame analysis failed:', error.message);
    } finally {
      finishAnalyzeCycle(startedAt);
    }
  }

  async function runInferenceFromBitmap(imageBitmap, targetWidth, targetHeight) {
    if (analyzeInFlight) {
      analyzePending = true;
      imageBitmap.close();
      return;
    }

    if (!window.YoloClient?.isActive()) {
      imageBitmap.close();
      return;
    }

    analyzeInFlight = true;
    const startedAt = performance.now();
    const { cameraId, zone } = getCameraContext();

    try {
      const data = await window.YoloClient.analyzeImageBitmap(
        imageBitmap,
        targetWidth,
        targetHeight,
        cameraId,
        zone,
      );
      framesAnalyzed += 1;
      deliverDetections(data, targetWidth, targetHeight);
    } catch (error) {
      console.error('Frame analysis failed:', error.message);
    } finally {
      finishAnalyzeCycle(startedAt);
    }
  }

  function ensureCaptureCanvas(width, height) {
    if (!captureCanvas) {
      captureCanvas = document.createElement('canvas');
      captureCtx = captureCanvas.getContext('2d', { alpha: false });
    }

    if (captureCanvas.width !== width || captureCanvas.height !== height) {
      captureCanvas.width = width;
      captureCanvas.height = height;
    }
  }

  function updateInferenceBadge() {
    if (!inferenceBadge) inferenceBadge = document.querySelector('.ai-inference-badge');
    if (!inferenceBadge || !isVideoFeedActive) return;

    const backend = window.YoloClient?.isActive() ? window.YoloClient.getBackend() : '';
    const label = `● AI Inference ~${inferenceFps} fps${backend ? ` · ${backend}` : ''}`;
    if (inferenceBadge.textContent !== label) inferenceBadge.textContent = label;
  }

  async function captureAndAnalyzeFrameMainThread() {
    if (!liveVideo.videoWidth || isPaused) return;

    if (analyzeInFlight) {
      analyzePending = true;
      return;
    }

    analyzeInFlight = true;
    const startedAt = performance.now();
    const { targetWidth, targetHeight } = getCaptureDimensions();
    const { cameraId, zone } = getCameraContext();

    ensureCaptureCanvas(targetWidth, targetHeight);
    captureCtx.drawImage(liveVideo, 0, 0, targetWidth, targetHeight);

    try {
      if (window.YoloClient?.isActive()) {
        const data = await window.YoloClient.analyzeCanvas(
          captureCanvas,
          targetWidth,
          targetHeight,
          cameraId,
          zone,
        );
        framesAnalyzed += 1;
        deliverDetections(data, targetWidth, targetHeight);
        return;
      }

      const blob = await new Promise((resolve) => {
        captureCanvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY);
      });

      if (!blob) return;

      const formData = new FormData();
      formData.append('image', blob, 'frame.jpg');
      formData.append('cameraId', cameraId);
      formData.append('zone', zone);

      const response = await fetch('/api/analyze', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('Frame analysis failed:', response.status, errorText);
        return;
      }

      const data = await response.json();
      framesAnalyzed += 1;
      deliverDetections(data, targetWidth, targetHeight);
    } catch (error) {
      console.error('Frame analysis failed:', error.message);
    } finally {
      finishAnalyzeCycle(startedAt);
    }
  }

  async function captureAndAnalyzeFrame() {
    await scheduleFrameCapture();
  }

  async function handleFileUpload(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async () => {
      showStaticFrame(reader.result);

      const cameraId = selectedCamera?.id || document.getElementById('uploadCameraId')?.value || 'CAM-01';
      const zone = selectedCamera?.zone || document.getElementById('uploadZone')?.value || 'Unknown Zone';

      try {
        if (window.YoloClient?.isActive()) {
          const img = new Image();
          img.onload = async () => {
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            canvas.getContext('2d').drawImage(img, 0, 0);
            const data = await window.YoloClient.analyzeCanvas(
              canvas,
              img.naturalWidth,
              img.naturalHeight,
              cameraId,
              zone,
            );
            window.Dashboard?.handleDetections({ ...data, still: true });
          };
          img.src = reader.result;
          return;
        }

        const formData = new FormData();
        formData.append('image', file);
        formData.append('cameraId', cameraId);
        formData.append('zone', zone);

        const response = await fetch('/api/analyze', {
          method: 'POST',
          body: formData,
        });

        const data = await response.json();
        if (window.Dashboard) {
          window.Dashboard.handleDetections({ ...data, still: true });
        }
      } catch (error) {
        console.error('Upload analysis failed:', error.message);
      }
    };

    reader.readAsDataURL(file);
  }

  /*
   * Feeds a fresh inference result into the tracker. The actual painting is
   * done by renderOverlayLoop() at display rate, which is what makes the boxes
   * glide instead of teleporting between inference results.
   */
  function drawBoundingBoxes(detections, imageWidth, imageHeight) {
    window.DetectionTracks.update(detections, imageWidth, imageHeight);
    overlayDirty = true;
    startOverlayLoop();
  }

  function startOverlayLoop() {
    if (overlayRafId) return;
    lastOverlayTs = 0;
    overlayRafId = requestAnimationFrame(renderOverlayLoop);
  }

  function stopOverlayLoop() {
    if (!overlayRafId) return;
    cancelAnimationFrame(overlayRafId);
    overlayRafId = null;
  }

  function renderOverlayLoop(timestamp) {
    const deltaMs = lastOverlayTs ? timestamp - lastOverlayTs : 16;
    lastOverlayTs = timestamp;

    /* Tracks only age while frames are actually flowing. A paused video or a
       single uploaded still keeps its boxes instead of fading them out. */
    const frozen = isPaused || !isVideoFeedActive;
    const { tracks, animating } = window.DetectionTracks.step(deltaMs, { frozen });

    if (tracks.length === 0) {
      /* Nothing left to animate — stop burning frames until new results land. */
      overlayRafId = null;
      clearOverlayCanvas();
      hideHighRiskHud();
      return;
    }

    overlayRafId = requestAnimationFrame(renderOverlayLoop);

    /* Skip the repaint while every track sits still: same pixels, no work. */
    if (!animating && !overlayDirty) return;

    paintTracks(tracks);
    overlayDirty = false;
  }

  function clearOverlayCanvas() {
    if (!detectionCanvas) return;
    const ctx = detectionCanvas.getContext('2d');
    ctx.clearRect(0, 0, detectionCanvas.width, detectionCanvas.height);
  }

  function hideHighRiskHud() {
    if (!highRiskHudVisible) return;
    highRiskHudVisible = false;
    if (highRiskBadge) highRiskBadge.style.display = 'none';
  }

  /*
   * One tag per box: class name in bold, confidence in a lighter weight,
   * attached flush to the box's top-left corner. Flips inside the box when
   * there is no room above it.
   */
  function drawDetectionLabel(ctx, box, color, className, percent) {
    const fontSize = 10;
    const padX = 6;
    const gap = 6;
    const tagH = 18;
    const radius = 3;
    const baseline = fontSize - 1 + (tagH - fontSize) / 2;
    const classFont = `600 ${fontSize}px "IBM Plex Mono", JetBrains Mono, monospace`;
    const valueFont = `400 ${fontSize}px "IBM Plex Mono", JetBrains Mono, monospace`;
    const valueText = `${percent}%`;

    ctx.font = classFont;
    const classW = ctx.measureText(className).width;
    ctx.font = valueFont;
    const valueW = ctx.measureText(valueText).width;
    const tagW = Math.ceil(padX + classW + gap + valueW + padX);

    const outside = box.y - tagH >= 0;
    const tagX = Math.max(0, Math.min(box.x, detectionCanvas.width - tagW));
    const tagY = outside ? box.y - tagH : box.y;

    /* Round only the corners that are not glued to the box edge. */
    const radii = outside ? [radius, radius, 0, 0] : [0, 0, radius, radius];
    ctx.fillStyle = color;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(tagX, tagY, tagW, tagH, radii);
    else ctx.rect(tagX, tagY, tagW, tagH);
    ctx.fill();

    const textY = tagY + baseline;
    ctx.fillStyle = '#ffffff';
    ctx.font = classFont;
    ctx.fillText(className, tagX + padX, textY);
    ctx.globalAlpha *= 0.8;
    ctx.font = valueFont;
    ctx.fillText(valueText, tagX + padX + classW + gap, textY);
  }

  function paintTracks(tracks) {
    if (!detectionCanvas) return;

    const mediaEl = getActiveMediaElement();
    if (!mediaEl || !syncCanvasSize()) return;

    const ctx = detectionCanvas.getContext('2d');
    ctx.clearRect(0, 0, detectionCanvas.width, detectionCanvas.height);

    const { offsetX, offsetY, renderW, renderH } = getContainRenderRect(
      mediaEl,
      detectionCanvas.width,
      detectionCanvas.height,
    );

    ctx.textBaseline = 'alphabetic';

    let topHighRisk = null;

    tracks.forEach((track) => {
      const box = {
        x: offsetX + track.current.x * renderW,
        y: offsetY + track.current.y * renderH,
        w: track.current.width * renderW,
        h: track.current.height * renderH,
      };

      const color = getDetectionColor(track.detection);
      const percent = Math.round(track.confidence * 100);

      ctx.globalAlpha = track.alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      drawCornerAccents(ctx, box, color);

      drawDetectionLabel(ctx, box, color, track.objectClass, percent);
      ctx.globalAlpha = 1;

      const riskLevel = track.detection.riskLevel;
      if ((riskLevel === 'HIGH' || riskLevel === 'CRITICAL') && track.alpha > 0.5) {
        topHighRisk = { detection: track.detection, box, percent };
      }
    });

    if (!topHighRisk) {
      hideHighRiskHud();
      return;
    }

    if (!highRiskHudVisible) {
      highRiskHudVisible = true;
      highRiskBadge.style.display = 'block';
    }

    const badgeLabel = `${topHighRisk.detection.riskLevel} RISK`;
    if (highRiskBadge.textContent !== badgeLabel) highRiskBadge.textContent = badgeLabel;
  }

  function takeScreenshot() {
    const canvas = document.createElement('canvas');
    const source = liveVideo.style.display !== 'none' ? liveVideo : staticFrame;

    if (!source || (source === liveVideo && !liveVideo.videoWidth)) {
      alert('No frame available for capture.');
      return;
    }

    canvas.width = source.videoWidth || source.naturalWidth || 1280;
    canvas.height = source.videoHeight || source.naturalHeight || 720;
    const ctx = canvas.getContext('2d');
    ctx.filter = videoWrapper?.classList.contains('is-cctv-active')
      ? 'saturate(0.7) contrast(1.08) brightness(0.95)'
      : 'none';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);

    const now = new Date();
    const stamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
      String(now.getSeconds()).padStart(2, '0'),
    ].join('');

    const link = document.createElement('a');
    link.href = canvas.toDataURL('image/jpeg');
    link.download = `threadvision_screenshot_${stamp}.jpg`;
    link.click();
  }

  function toggleRecording() {
    if (!stream) {
      alert('Recording available for live webcam only.');
      return;
    }

    if (!isRecording) {
      recordedChunks = [];
      mediaRecorder = new MediaRecorder(stream);
      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordedChunks.push(event.data);
      };
      mediaRecorder.onstop = () => {
        const blob = new Blob(recordedChunks, { type: 'video/webm' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `threadvision_recording_${Date.now()}.webm`;
        link.click();
      };
      mediaRecorder.start();
      isRecording = true;
      recordBtn.classList.add('recording', 'active');
      return;
    }

    mediaRecorder.stop();
    isRecording = false;
    recordBtn.classList.remove('recording', 'active');
  }

  function showStaticFrame(dataUrl) {
    invalidateOverlaySize();
    staticFrame.src = dataUrl;
    staticFrame.style.display = 'block';
    liveVideo.style.display = 'none';
    videoPlaceholder.style.display = 'none';
    setCctvMode(true);
  }

  function clearDetections() {
    window.DetectionTracks.clear();
    stopOverlayLoop();
    overlayDirty = false;
    clearOverlayCanvas();
    hideHighRiskHud();
  }

  function getCameras() {
    return [...cameras];
  }

  return {
    init,
    autoStart,
    startCamera,
    stopCamera,
    captureAndAnalyzeFrame,
    handleFileUpload,
    drawBoundingBoxes,
    takeScreenshot,
    toggleRecording,
    showStaticFrame,
    clearDetections,
    loadCameras,
    getCameras,
  };
})();
