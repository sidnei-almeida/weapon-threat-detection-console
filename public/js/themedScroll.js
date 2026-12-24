/*
 * Thin scroll indicator in the console's own style for the two side columns.
 * The browser's scrollbar is hidden; wheel, touch and keyboard still work, and
 * the thumb can be dragged.
 */
(() => {
  function attach(area) {
    const thumb = document.createElement('div');
    thumb.className = 'themed-scroll-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    area.append(thumb);
    area.classList.add('themed-scroll');

    const refresh = () => {
      const { scrollHeight, clientHeight, scrollTop } = area;
      const overflows = scrollHeight > clientHeight + 1;
      thumb.hidden = !overflows;
      if (!overflows) return;
      const height = Math.max(32, (clientHeight * clientHeight) / scrollHeight);
      const travel = (clientHeight - height) * (scrollTop / (scrollHeight - clientHeight));
      thumb.style.height = `${height}px`;
      thumb.style.transform = `translateY(${scrollTop + travel}px)`;
    };

    thumb.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      thumb.setPointerCapture(event.pointerId);
      const startY = event.clientY;
      const startTop = area.scrollTop;
      const ratio = (area.scrollHeight - area.clientHeight) / (area.clientHeight - thumb.offsetHeight);
      const move = (e) => { area.scrollTop = startTop + (e.clientY - startY) * ratio; };
      thumb.addEventListener('pointermove', move);
      thumb.addEventListener('lostpointercapture', () => thumb.removeEventListener('pointermove', move), { once: true });
    });

    area.addEventListener('scroll', refresh, { passive: true });
    const observer = new ResizeObserver(refresh);
    observer.observe(area);
    [...area.children].forEach((child) => { if (child !== thumb) observer.observe(child); });
    refresh();
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.sidebar-left, .sidebar-right').forEach(attach);
  });
})();
