/*
 * Detection timeline for one clip.
 *
 * Results are stored by the time of the video frame they came from, not by the
 * moment they arrived. The player asks "where are the boxes at this frame?" and
 * gets an interpolated answer, so slow inference costs detail, never delay.
 *
 * Because both sides of the current frame are known, boxes can be smoothed with
 * a centered window, which removes model jitter without adding lag.
 *
 * Geometry is normalized (0-1) and times are in seconds. No DOM access here:
 * the module is also loaded by the Node tests.
 */
(function attachDetectionTimeline(scope) {
  const MATCH_IOU = 0.2;
  /* Fallback match when the object moved more than its own size between two
     results: same class, centers within this many box diagonals. */
  const MAX_CENTER_DISTANCE = 1.0;
  /* A track survives this long without a sighting, so one missed frame does
     not blink the box out. */
  const BRIDGE_S = 0.35;
  const MAX_HOLD_S = 0.4;
  const FADE_S = 0.1;
  const SMOOTH_S = 0.12;
  /* Frame widths (or heights) per second below which an object is still. */
  const MOVING_SPEED = 0.06;
  const RECT_KEYS = ['x', 'y', 'width', 'height'];

  function normalizeRect(boundingBox, imageWidth, imageHeight) {
    const width = boundingBox.width / imageWidth;
    const height = boundingBox.height / imageHeight;
    return {
      x: boundingBox.x / imageWidth - width / 2,
      y: boundingBox.y / imageHeight - height / 2,
      width,
      height,
    };
  }

  function rectIoU(a, b) {
    const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    const intersection = Math.max(0, w) * Math.max(0, h);
    const union = a.width * a.height + b.width * b.height - intersection;
    return union > 0 ? intersection / union : 0;
  }

  function centerDistance(a, b) {
    const dx = (a.x + a.width / 2) - (b.x + b.width / 2);
    const dy = (a.y + a.height / 2) - (b.y + b.height / 2);
    const diagonal = Math.max(Math.hypot(a.width, a.height), Math.hypot(b.width, b.height));
    return diagonal > 0 ? Math.hypot(dx, dy) / diagonal : Infinity;
  }

  /* Any overlap match beats any distance match. */
  function matchScore(a, b) {
    const iou = rectIoU(a, b);
    if (iou > MATCH_IOU) return 1 + iou;
    const distance = centerDistance(a, b);
    return distance < MAX_CENTER_DISTANCE ? 1 - distance : 0;
  }

  function regionName(x, y) {
    const vertical = ['upper', 'middle', 'lower'][Math.min(2, Math.max(0, Math.floor(y * 3)))];
    const horizontal = ['left', 'center', 'right'][Math.min(2, Math.max(0, Math.floor(x * 3)))];
    return vertical === 'middle' && horizontal === 'center' ? 'center' : `${vertical} ${horizontal}`;
  }

  function create({ duration, stepS }) {
    const slotCount = Math.max(1, Math.floor((duration - 0.02) / stepS) + 1);
    const slots = new Uint8Array(slotCount);
    /* Sorted by time: { t, detections, imageWidth, imageHeight, rects }. */
    const keyframes = [];
    let tracks = [];
    let tracksDirty = false;
    let filled = 0;

    function add(t, { detections = [], imageWidth, imageHeight }) {
      const keyframe = {
        t,
        detections,
        imageWidth,
        imageHeight,
        rects: detections.map((d) => normalizeRect(d.boundingBox, imageWidth, imageHeight)),
      };
      let index = keyframes.length;
      while (index > 0 && keyframes[index - 1].t > t) index -= 1;
      if (index > 0 && Math.abs(keyframes[index - 1].t - t) < 1e-4) keyframes[index - 1] = keyframe;
      else keyframes.splice(index, 0, keyframe);
      tracksDirty = true;
    }

    /* Index of the last keyframe at or before `t`, -1 when there is none. */
    function indexAt(t) {
      let low = 0;
      let high = keyframes.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (keyframes[middle].t <= t + 1e-4) low = middle + 1;
        else high = middle;
      }
      return low - 1;
    }

    function linkTracks() {
      const linked = [];

      keyframes.forEach((keyframe, k) => {
        const previousT = k > 0 ? keyframes[k - 1].t : -Infinity;
        const oldest = Math.min(previousT, keyframe.t - BRIDGE_S) - 1e-4;
        const open = linked.filter((track) => track.points[track.points.length - 1].t >= oldest);
        const pairs = [];

        keyframe.detections.forEach((detection, d) => {
          open.forEach((track) => {
            if (track.objectClass !== detection.objectClass) return;
            const score = matchScore(track.points[track.points.length - 1].rect, keyframe.rects[d]);
            if (score > 0) pairs.push({ score, track, d });
          });
        });

        pairs.sort((a, b) => b.score - a.score);
        const usedTracks = new Set();
        const usedDetections = new Set();
        const pointFor = (d) => ({
          t: keyframe.t,
          k,
          rect: keyframe.rects[d],
          confidence: keyframe.detections[d].confidence,
          detection: keyframe.detections[d],
        });

        pairs.forEach(({ track, d }) => {
          if (usedTracks.has(track) || usedDetections.has(d)) return;
          usedTracks.add(track);
          usedDetections.add(d);
          track.points.push(pointFor(d));
        });

        keyframe.detections.forEach((detection, d) => {
          if (usedDetections.has(d)) return;
          linked.push({ objectClass: detection.objectClass, points: [pointFor(d)] });
        });
      });

      linked.forEach((track, index) => {
        const { points } = track;
        const first = points[0];
        const last = points[points.length - 1];
        const before = first.k > 0 ? first.t - keyframes[first.k - 1].t : 0;
        const after = last.k < keyframes.length - 1 ? keyframes[last.k + 1].t - last.t : MAX_HOLD_S * 2;
        track.id = `TRK-${index + 1}`;
        track.startT = first.t - Math.max(FADE_S, Math.min(MAX_HOLD_S, before / 2));
        track.endT = last.t + Math.max(FADE_S, Math.min(MAX_HOLD_S, after / 2));
        track.smooth = points.map((point, i) => smoothPoint(points, i));
      });

      tracks = linked;
      tracksDirty = false;
    }

    function smoothPoint(points, center) {
      const sum = { x: 0, y: 0, width: 0, height: 0 };
      let confidence = 0;
      let total = 0;
      /* Mirror the window at the ends so an edge point is not pulled inwards. */
      const reach = Math.min(
        SMOOTH_S,
        points[center].t - points[0].t + 1e-3,
        points[points.length - 1].t - points[center].t + 1e-3,
      );

      for (let i = center; i >= 0 && points[center].t - points[i].t <= reach; i -= 1) accumulate(i);
      for (let i = center + 1; i < points.length && points[i].t - points[center].t <= reach; i += 1) accumulate(i);

      function accumulate(i) {
        const weight = 1 - Math.abs(points[i].t - points[center].t) / (SMOOTH_S + 0.02);
        RECT_KEYS.forEach((key) => { sum[key] += points[i].rect[key] * weight; });
        confidence += points[i].confidence * weight;
        total += weight;
      }

      RECT_KEYS.forEach((key) => { sum[key] /= total; });
      return { rect: sum, confidence: confidence / total };
    }

    function sample(t) {
      if (tracksDirty) linkTracks();
      const visible = [];

      tracks.forEach((track) => {
        const alpha = Math.min(1, (t - track.startT) / FADE_S, (track.endT - t) / FADE_S);
        if (alpha <= 0) return;

        const { points, smooth } = track;
        let right = 0;
        while (right < points.length && points[right].t < t) right += 1;
        const b = Math.min(right, points.length - 1);
        const a = right === 0 ? 0 : right - 1;
        const span = points[b].t - points[a].t;
        const mix = span > 0 ? Math.min(1, (t - points[a].t) / span) : 0;
        const current = {};
        RECT_KEYS.forEach((key) => {
          current[key] = smooth[a].rect[key] + (smooth[b].rect[key] - smooth[a].rect[key]) * mix;
        });

        visible.push({
          id: track.id,
          objectClass: track.objectClass,
          detection: points[mix < 0.5 ? a : b].detection,
          confidence: smooth[a].confidence + (smooth[b].confidence - smooth[a].confidence) * mix,
          current,
          alpha,
        });
      });

      return visible;
    }

    /* Tracks as known at time `t`: nothing the operator has not seen yet. */
    function tracksUntil(t) {
      if (tracksDirty) linkTracks();
      return tracks
        .filter((track) => track.points[0].t <= t + 1e-4)
        .map((track) => {
          const points = track.points.filter((point) => point.t <= t + 1e-4);
          return {
            objectClass: track.objectClass,
            points,
            startT: Math.max(0, points[0].t),
            endT: Math.min(t, Math.max(track.endT - FADE_S, points[points.length - 1].t)),
          };
        });
    }

    /* Plain facts about one detection and its track up to that moment. */
    function describe(detection) {
      if (tracksDirty) linkTracks();
      const track = tracks.find((item) => item.points.some((point) => point.detection === detection));
      if (!track) return null;

      const points = track.points.slice(0, track.points.findIndex((p) => p.detection === detection) + 1);
      const last = points[points.length - 1];
      const confidences = points.map((point) => point.confidence);
      const earlier = points.find((point) => point.t >= last.t - 0.6);
      const centerX = last.rect.x + last.rect.width / 2;
      const centerY = last.rect.y + last.rect.height / 2;
      const seconds = last.t - earlier.t;
      const speedX = seconds > 0 ? (centerX - earlier.rect.x - earlier.rect.width / 2) / seconds : 0;
      const speedY = seconds > 0 ? (centerY - earlier.rect.y - earlier.rect.height / 2) / seconds : 0;
      const directions = [];
      if (Math.abs(speedY) > MOVING_SPEED) directions.push(speedY > 0 ? 'down' : 'up');
      if (Math.abs(speedX) > MOVING_SPEED) directions.push(speedX > 0 ? 'right' : 'left');

      return {
        visibleS: last.t - points[0].t,
        sightings: points.length,
        average: confidences.reduce((sum, value) => sum + value, 0) / confidences.length,
        lowest: Math.min(...confidences),
        highest: Math.max(...confidences),
        region: regionName(centerX, centerY),
        areaShare: last.rect.width * last.rect.height,
        motion: points.length < 2 ? null : (directions.join(' and ') || 'still'),
      };
    }

    /* Seconds an object spent over each cell of a grid laid on the frame. */
    function heat(columns, rows, untilT) {
      const cells = new Float32Array(columns * rows);

      keyframes.forEach((keyframe, k) => {
        if (keyframe.t > untilT) return;
        const next = k < keyframes.length - 1 ? keyframes[k + 1].t : keyframe.t + stepS;
        const seconds = Math.min(MAX_HOLD_S * 2, Math.max(0, Math.min(next, untilT + stepS) - keyframe.t));

        keyframe.rects.forEach((rect) => {
          const x1 = Math.max(0, Math.floor(rect.x * columns));
          const x2 = Math.min(columns - 1, Math.floor((rect.x + rect.width) * columns - 1e-6));
          const y1 = Math.max(0, Math.floor(rect.y * rows));
          const y2 = Math.min(rows - 1, Math.floor((rect.y + rect.height) * rows - 1e-6));
          for (let y = y1; y <= y2; y += 1) {
            for (let x = x1; x <= x2; x += 1) cells[y * columns + x] += seconds;
          }
        });
      });

      return cells;
    }

    /* True when playback at `t` has enough analyzed frames waiting for it. */
    function isCovered(t, framesAhead) {
      if (filled === slotCount && keyframes.length === slotCount) return true;
      const last = keyframes[keyframes.length - 1];
      if (!last) return false;
      return last.t >= (slotCount - 2) * stepS || keyframes.length - 1 - indexAt(t) >= framesAhead;
    }

    /*
     * Which frame to analyze next. Coarse first: spread results `stride` slots
     * apart so the analysis stays ahead of playback, then keep halving the gaps
     * until every slot is filled. Everything ahead of `fromT` comes before what
     * was already shown, which only matters if the clip is played again.
     */
    function claimNext(fromT, stride) {
      const from = Math.min(slotCount, Math.max(0, Math.ceil(fromT / stepS - 1e-6)));
      const slot = pickSlot(from, slotCount, stride) ?? pickSlot(0, from, stride);
      if (slot === null) return null;
      slots[slot] = 1;
      filled += 1;
      return { slot, t: slot * stepS };
    }

    function pickSlot(start, end, stride) {
      for (let gap = Math.max(1, Math.min(stride, slotCount)); gap >= 1; gap = Math.floor(gap / 2)) {
        const slot = findGap(start, end, gap);
        if (slot !== null) return slot;
      }
      return null;
    }

    /* First empty slot in [start, end) at least `gap` after the last filled one. */
    function findGap(start, end, gap) {
      let last = start - 1;
      while (last >= 0 && !slots[last]) last -= 1;
      if (last < 0) last = -gap;

      for (let i = start; i < end; i += 1) {
        if (slots[i]) {
          last = i;
        } else if (i - last >= gap || (i === slotCount - 1 && gap > 1)) {
          let next = i + 1;
          while (next < slotCount && !slots[next]) next += 1;
          /* A gap shorter than two strides is best split in the middle. */
          if (next < slotCount && last >= 0 && next - last < gap * 2) {
            return Math.max(i, (last + next) >> 1);
          }
          return i;
        }
      }
      return null;
    }

    function release(slot) {
      if (!slots[slot]) return;
      slots[slot] = 0;
      filled -= 1;
    }

    return {
      add,
      sample,
      claimNext,
      release,
      tracksUntil,
      describe,
      heat,
      isCovered,
      duration,
      keyframeIndexAt: indexAt,
      keyframe: (index) => keyframes[index],
      get size() { return keyframes.length; },
      get progress() { return filled / slotCount; },
      get complete() { return filled === slotCount; },
    };
  }

  const api = { create, regionName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else scope.DetectionTimeline = api;
}(typeof self !== 'undefined' ? self : this));
