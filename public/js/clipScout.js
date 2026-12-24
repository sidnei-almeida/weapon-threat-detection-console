/*
 * Clip scout: analyzes a clip ahead of what the operator is watching.
 *
 * A second, hidden <video> jumps to frames the player has not reached yet and
 * runs the model on them. By the time a frame is shown its boxes are already on
 * the timeline. While the model works on one frame the next one is decoded, so
 * seeking costs almost nothing.
 */
window.ClipScout = (() => {
  const MAX_FRAME_WIDTH = 640;
  const SEEK_TIMEOUT_MS = 4000;
  /* Analyze a bit faster than playback so the lead grows instead of eroding. */
  const HEADROOM = 1.3;
  const MAX_FAILURES = 5;
  /* Longest a single video frame stays on screen (20 fps). */
  const MAX_FRAME_S = 0.05;

  function once(target, event, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error(`${event} timed out`)), timeoutMs);
      const onEvent = () => finish();
      const onError = () => finish(new Error('clip could not be decoded'));
      function finish(error) {
        clearTimeout(timer);
        target.removeEventListener(event, onEvent);
        target.removeEventListener('error', onError);
        if (error) reject(error);
        else resolve();
      }
      target.addEventListener(event, onEvent);
      target.addEventListener('error', onError);
    });
  }

  function whenVisible() {
    if (!document.hidden) return Promise.resolve();
    return new Promise((resolve) => {
      document.addEventListener('visibilitychange', function check() {
        if (document.hidden) return;
        document.removeEventListener('visibilitychange', check);
        resolve();
      });
    });
  }

  /*
   * options:
   *   url        clip to analyze
   *   fps        ceiling of analyzed frames per second of video
   *   timeline   existing timeline to continue, if any
   *   analyze    (bitmap, width, height) => Promise<{ detections, ... }>
   *   playhead   () => ({ t, playing }), position of the visible player
   *   onProgress ({ timeline, cycleMs, done }) after every stored result
   */
  function start({ url, fps, timeline: existing, analyze, playhead, onProgress }) {
    let alive = true;
    let timeline = existing || null;
    let cycleMs = 0;
    let video = null;

    async function openVideo() {
      video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.src = url;
      if (video.readyState < 2) await once(video, 'loadeddata', 20000);
    }

    /*
     * Returns the frame at `t` with the time the browser reports for it. The
     * picture is ready when the seek ends, but the report may come later, even
     * during the next seek. Only a report that fits this seek counts; without
     * one, the requested time is right to within one frame.
     */
    async function grab(t) {
      /* Just past the slot, so rounding never lands on the previous frame. */
      const target = Math.min(t + 0.002, Math.max(0, video.duration - 0.01));
      let frameT = target;

      if (Math.abs(video.currentTime - target) > 1e-4) {
        let callbackId;
        const listen = (_, { mediaTime }) => {
          if (mediaTime <= target + 1e-3 && target - mediaTime < MAX_FRAME_S) frameT = mediaTime;
          else callbackId = video.requestVideoFrameCallback(listen);
        };
        callbackId = video.requestVideoFrameCallback?.(listen);

        const seeked = once(video, 'seeked', SEEK_TIMEOUT_MS);
        video.currentTime = target;
        await seeked;
        if (callbackId !== undefined) video.cancelVideoFrameCallback(callbackId);
      }

      const scale = Math.min(1, MAX_FRAME_WIDTH / video.videoWidth);
      const width = Math.round(video.videoWidth * scale);
      const height = Math.round(video.videoHeight * scale);
      const bitmap = await createImageBitmap(video, {
        resizeWidth: width,
        resizeHeight: height,
        resizeQuality: 'low',
      }).catch(() => createImageBitmap(video));

      return { t: frameT, bitmap, width: bitmap.width, height: bitmap.height };
    }

    async function run() {
      await openVideo();
      if (!alive) return;
      if (!timeline) timeline = window.DetectionTimeline.create({ duration: video.duration, stepS: 1 / fps });

      let failures = 0;
      let inference = Promise.resolve();
      let lastResultAt = performance.now();

      while (alive) {
        await whenVisible();
        if (!alive) break;

        const stride = Math.max(1, Math.ceil(((cycleMs || 300) / 1000) * HEADROOM * fps));
        /* The answer lands about two cycles from now: do not aim at frames
           that will already have been shown by then. */
        const { t: position, playing } = playhead();
        const lead = playing ? (2 * cycleMs) / 1000 : 0;
        const claim = timeline.claimNext(position + lead, stride);
        if (!claim) break;

        try {
          const frame = await grab(claim.t);
          await inference;
          if (!alive) {
            frame.bitmap.close();
            break;
          }
          inference = analyze(frame.bitmap, frame.width, frame.height).then((result) => {
            if (!alive) return;
            const now = performance.now();
            const elapsed = now - lastResultAt;
            lastResultAt = now;
            cycleMs = cycleMs ? cycleMs * 0.7 + elapsed * 0.3 : elapsed;
            failures = 0;
            timeline.add(frame.t, {
              detections: result.detections || [],
              imageWidth: result.imageWidth || frame.width,
              imageHeight: result.imageHeight || frame.height,
            });
            onProgress({ timeline, cycleMs, done: false });
          }).catch((error) => fail(claim.slot, error));
        } catch (error) {
          fail(claim.slot, error);
        }

        if (failures >= MAX_FAILURES) break;
      }

      await inference;
      if (alive) onProgress({ timeline, cycleMs, done: timeline.complete });
      close();

      function fail(slot, error) {
        failures += 1;
        timeline.release(slot);
        console.error('Frame analysis failed:', error.message);
      }
    }

    function close() {
      if (!video) return;
      video.removeAttribute('src');
      video.load();
      video = null;
    }

    const finished = run().catch((error) => {
      console.error('Clip analysis stopped:', error.message);
      close();
    });

    return {
      finished,
      stop() { alive = false; },
    };
  }

  return { start };
})();
