/*
 * "Detection history" panel: the last sightings and how long ago each was.
 *
 * Every analyzed frame reports its objects, several times a second. Reports of
 * the same object on the same camera belong to one sighting, so they share one
 * row, whose age counts from the last time the object was seen.
 */
(function expose(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DetectionHistory = api;
}(typeof self !== 'undefined' ? self : this, () => {
  const MAX_ROWS = 4;
  /* Out of view for longer than this, the object counts as a new sighting. */
  const SAME_SIGHTING_MS = 3000;
  const NOW_MS = 2000;
  const ROW_OPACITY = [1, 0.85, 0.7, 0.55];

  function formatAge(ageMs) {
    if (ageMs < NOW_MS) return 'now';
    const seconds = Math.floor(ageMs / 1000);
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    return `${Math.floor(minutes / 60)}h ago`;
  }

  /* Newest sighting first. Returns true when a row was added. */
  function record(sightings, { objectClass, cameraId, threat, at }) {
    const known = sightings.find((sighting) => sighting.objectClass === objectClass
      && sighting.cameraId === cameraId
      && at - sighting.lastSeen <= SAME_SIGHTING_MS);
    if (known) {
      known.lastSeen = at;
      known.threat = known.threat || threat;
      return false;
    }

    sightings.unshift({ objectClass, cameraId, threat, lastSeen: at });
    sightings.length = Math.min(sightings.length, MAX_ROWS);
    return true;
  }

  function span(className, text) {
    const el = document.createElement('span');
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  function buildRow(sighting) {
    const row = document.createElement('div');
    row.className = 'detection-history-row';
    const left = span('detection-history-left');
    const camera = sighting.cameraId ? ` · ${sighting.cameraId.replace('-', ' ')}` : '';
    left.append(span('detection-history-dot'), span('detection-history-label', `${sighting.objectClass}${camera}`));
    row.append(left, span('detection-history-time'));
    return row;
  }

  function createPanel(list) {
    const sightings = [];

    function refresh() {
      const now = Date.now();
      sightings.forEach((sighting, index) => {
        const row = list.children[index];
        const dot = row.querySelector('.detection-history-dot');
        dot.classList.toggle('detection-history-dot--threat', sighting.threat);
        dot.classList.toggle('detection-history-dot--clear', !sighting.threat);
        row.querySelector('.detection-history-time').textContent = formatAge(now - sighting.lastSeen);
      });
    }

    function add(sighting) {
      if (record(sightings, { ...sighting, at: Date.now() })) {
        list.replaceChildren(...sightings.map(buildRow));
        [...list.children].forEach((row, index) => {
          row.style.setProperty('--row-opacity', String(ROW_OPACITY[index]));
          row.classList.toggle('detection-history-row--last', index === sightings.length - 1);
        });
      }
      refresh();
    }

    return { add, refresh };
  }

  return { createPanel, record, formatAge };
}));
