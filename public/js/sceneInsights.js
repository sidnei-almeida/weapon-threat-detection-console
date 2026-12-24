/*
 * Visual evidence for the operator: close-up of the detected object, where the
 * risk score comes from, when each object was seen in the clip and which part
 * of the camera view it occupied. Everything is derived from the detection
 * timeline and the threat model; nothing here is decorative.
 */
window.SceneInsights = (() => {
  const LANES = [
    { objectClass: 'Weapon: Gun', label: 'Gun' },
    { objectClass: 'Weapon: Knife', label: 'Knife' },
    { objectClass: 'Person with Mask', label: 'Masked person' },
  ];
  const HEAT_COLUMNS = 12;
  const HEAT_ROWS = 7;
  /* Seconds over a cell that already count as a lot, so one short sighting
     does not paint the map as hot as a long one. */
  const HEAT_FULL_S = 2;
  const CLOSE_UP_ZOOM = 2.6;
  const MIN_CLOSE_UP_WIDTH = 0.2;

  let el = null;
  let view = null;
  let clipDuration = 0;

  function elements() {
    if (el) return el;
    const byId = (id) => document.getElementById(id);
    el = {
      evidence: byId('evidenceFrame'),
      canvas: byId('evidenceCanvas'),
      tag: byId('evidenceTag'),
      state: byId('evidenceState'),
      place: byId('evidencePlace'),
      scoreBar: byId('scoreBar'),
      scoreList: byId('scoreList'),
      scoreTotal: byId('scoreTotal'),
      lanes: byId('sightingLanes'),
      sightingsTime: byId('sightingsTime'),
      heat: byId('zoneHeatmapGrid'),
      heatPeak: byId('zoneHeatPeak'),
    };
    buildLanes();
    buildHeat();
    el.lanes.addEventListener('click', (event) => {
      const track = event.target.closest('.sighting-track');
      if (!track || !clipDuration) return;
      const rect = track.getBoundingClientRect();
      window.VideoFeed.seekTo(((event.clientX - rect.left) / rect.width) * clipDuration);
    });
    return el;
  }

  function formatClock(seconds) {
    const total = Math.max(0, seconds);
    const minutes = Math.floor(total / 60);
    return `${minutes}:${(total % 60).toFixed(1).padStart(4, '0')}`;
  }

  /* ---------------- close-up ---------------- */

  function pickSubject(tracks) {
    const weapon = (track) => (track.objectClass.startsWith('Weapon:') ? 1 : 0);
    return [...tracks]
      .filter((track) => track.alpha > 0.5)
      .sort((a, b) => weapon(b) - weapon(a) || b.confidence - a.confidence)[0] || null;
  }

  function renderEvidence({ timeline, t, source, colorOf, isClip }) {
    const { canvas, evidence, tag, state, place } = el;
    const subject = pickSubject(timeline.sample(t));

    if (!subject || !source) {
      if (evidence.dataset.state === 'live') {
        evidence.dataset.state = 'last';
        state.textContent = 'Last seen';
      }
      return;
    }

    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.round(canvas.clientWidth * ratio);
    const height = Math.round(canvas.clientHeight * ratio);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const sourceW = source.videoWidth || source.naturalWidth;
    const sourceH = source.videoHeight || source.naturalHeight;
    const aspect = width / height;
    const box = {
      x: subject.current.x * sourceW,
      y: subject.current.y * sourceH,
      w: subject.current.width * sourceW,
      h: subject.current.height * sourceH,
    };
    const target = {
      w: Math.min(
        sourceW,
        sourceH * aspect,
        Math.max(box.w * CLOSE_UP_ZOOM, box.h * CLOSE_UP_ZOOM * aspect, sourceW * MIN_CLOSE_UP_WIDTH),
      ),
      cx: box.x + box.w / 2,
      cy: box.y + box.h / 2,
    };

    /* Follow the object like a camera operator would, without jitter. */
    const follow = view && evidence.dataset.state === 'live' && isClip ? 0.4 : 1;
    if (!view) view = { ...target };
    Object.keys(target).forEach((key) => { view[key] += (target[key] - view[key]) * follow; });

    const cropW = view.w;
    const cropH = cropW / aspect;
    const cropX = Math.min(sourceW - cropW, Math.max(0, view.cx - cropW / 2));
    const cropY = Math.min(sourceH - cropH, Math.max(0, view.cy - cropH / 2));
    const scale = width / cropW;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, cropX, cropY, cropW, cropH, 0, 0, width, height);
    drawCorners(ctx, {
      x: (box.x - cropX) * scale,
      y: (box.y - cropY) * scale,
      w: box.w * scale,
      h: box.h * scale,
    }, colorOf(subject.detection), ratio);

    evidence.dataset.state = 'live';
    tag.textContent = `${subject.objectClass.replace('Weapon: ', '')} ${Math.round(subject.confidence * 100)}%`;
    tag.style.background = colorOf(subject.detection);
    state.textContent = isClip ? 'In view' : 'Photo';
    const region = window.DetectionTimeline.regionName(target.cx / sourceW, target.cy / sourceH);
    place.textContent = isClip ? `${region} · ${formatClock(t)}` : region;
  }

  function drawCorners(ctx, box, color, ratio) {
    const arm = Math.min(16 * ratio, box.w / 3, box.h / 3);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2 * ratio;
    ctx.beginPath();
    [[0, 0, 1, 1], [1, 0, -1, 1], [0, 1, 1, -1], [1, 1, -1, -1]].forEach(([right, bottom, dx, dy]) => {
      const x = box.x + box.w * right;
      const y = box.y + box.h * bottom;
      ctx.moveTo(x + arm * dx, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + arm * dy);
    });
    ctx.stroke();
  }

  /* ---------------- score ---------------- */

  function renderScore(assessment) {
    const { scoreBar, scoreList, scoreTotal } = elements();
    const parts = (assessment?.breakdown || []).filter((part) => part.points > 0);
    const score = assessment?.score || 0;
    const level = (assessment?.level || 'NONE').toLowerCase();

    scoreTotal.textContent = score ? `${score} · ${level}` : 'No risk in view';
    scoreTotal.dataset.level = level;

    while (scoreBar.children.length > parts.length) scoreBar.lastChild.remove();
    while (scoreBar.children.length < parts.length) scoreBar.append(document.createElement('span'));
    parts.forEach((part, i) => { scoreBar.children[i].style.width = `${part.points}%`; });

    const rows = parts.length ? parts : [{ label: 'Nothing adds to the score now', points: null }];
    scoreList.replaceChildren(...rows.map((part) => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      const points = document.createElement('span');
      label.textContent = part.label;
      points.textContent = part.points === null ? '' : `+${part.points}`;
      row.append(label, points);
      return row;
    }));
  }

  /* ---------------- sightings ---------------- */

  function buildLanes() {
    el.lanes.replaceChildren(...LANES.map(({ label }) => {
      const lane = document.createElement('div');
      lane.className = 'sighting-lane';
      lane.innerHTML = `
        <span class="sighting-name">${label}</span>
        <span class="sighting-seconds">—</span>
        <span class="sighting-track"></span>
      `;
      return lane;
    }));
  }

  /* Overlapping tracks of one class count once. */
  function mergeSpans(tracks) {
    const spans = [];
    tracks
      .map(({ startT, endT }) => ({ start: startT, end: Math.max(endT, startT + 0.08) }))
      .sort((a, b) => a.start - b.start)
      .forEach((span) => {
        const last = spans[spans.length - 1];
        if (last && span.start <= last.end + 0.05) last.end = Math.max(last.end, span.end);
        else spans.push({ ...span });
      });
    return spans;
  }

  function renderSightings({ timeline, t, seenT, colorOf, isClip }) {
    const duration = isClip ? timeline.duration : 1;
    const tracks = timeline.tracksUntil(seenT);

    LANES.forEach(({ objectClass }, i) => {
      const lane = el.lanes.children[i];
      const [, seconds, track] = lane.children;
      const spans = mergeSpans(tracks.filter((item) => item.objectClass === objectClass));
      const total = spans.reduce((sum, span) => sum + span.end - span.start, 0);

      lane.classList.toggle('is-empty', spans.length === 0);
      seconds.textContent = spans.length === 0 ? '—' : (isClip ? `${total.toFixed(1)} s` : 'in photo');

      while (track.children.length > spans.length + 1) track.lastChild.remove();
      while (track.children.length < spans.length + 1) track.append(document.createElement('i'));
      const [playhead, ...marks] = track.children;
      playhead.className = 'sighting-playhead';
      playhead.hidden = !isClip;
      playhead.style.left = `${(t / duration) * 100}%`;
      marks.forEach((mark, k) => {
        mark.className = 'sighting-mark';
        mark.style.left = `${isClip ? (spans[k].start / duration) * 100 : 0}%`;
        mark.style.width = `${isClip ? ((spans[k].end - spans[k].start) / duration) * 100 : 100}%`;
        mark.style.background = colorOf({ objectClass });
      });
    });

    el.sightingsTime.textContent = isClip ? `${formatClock(t)} / ${formatClock(duration)}` : 'Photo';
  }

  /* ---------------- zone activity ---------------- */

  function buildHeat() {
    el.heat.style.setProperty('--columns', HEAT_COLUMNS);
    el.heat.replaceChildren(...Array.from({ length: HEAT_COLUMNS * HEAT_ROWS }, () => {
      const cell = document.createElement('span');
      cell.className = 'zone-cell';
      return cell;
    }));
  }

  function renderHeat({ timeline, seenT, source, isClip }) {
    const cells = timeline.heat(HEAT_COLUMNS, HEAT_ROWS, seenT);
    let peak = 0;
    cells.forEach((seconds, i) => { if (seconds > cells[peak]) peak = i; });
    const full = Math.max(cells[peak], isClip ? HEAT_FULL_S : 0) || 1;

    cells.forEach((seconds, i) => {
      el.heat.children[i].style.setProperty('--heat', (seconds / full).toFixed(2));
    });

    const width = source?.videoWidth || source?.naturalWidth;
    const height = source?.videoHeight || source?.naturalHeight;
    if (width && height) el.heat.style.aspectRatio = `${Math.max(1.3, width / height)}`;

    if (!cells[peak]) {
      el.heatPeak.textContent = 'No activity yet';
      return;
    }
    const region = window.DetectionTimeline.regionName(
      ((peak % HEAT_COLUMNS) + 0.5) / HEAT_COLUMNS,
      (Math.floor(peak / HEAT_COLUMNS) + 0.5) / HEAT_ROWS,
    );
    el.heatPeak.textContent = isClip ? `Peak: ${region} · ${cells[peak].toFixed(1)} s` : `Object: ${region}`;
  }

  /* ---------------- public API ---------------- */

  function update(scene) {
    elements();
    renderEvidence(scene);
    clipDuration = scene.isClip ? scene.timeline.duration : 0;
    renderSightings(scene);
    renderHeat(scene);
  }

  function reset() {
    if (!document.getElementById('evidenceFrame')) return;
    elements();
    view = null;
    clipDuration = 0;
    el.evidence.dataset.state = 'idle';
    el.sightingsTime.textContent = '';
    el.heatPeak.textContent = 'No activity yet';
    [...el.heat.children].forEach((cell) => cell.style.setProperty('--heat', 0));
    buildLanes();
    [...el.lanes.children].forEach((lane) => lane.classList.add('is-empty'));
    renderScore(null);
  }

  return { update, renderScore, reset };
})();
