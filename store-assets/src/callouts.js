/**
 * Shared by every screenshot-NN-*.html composition. Draws a dashed
 * elbow connector + dot from each `.callout` box to a hardcoded point on the
 * baked popup/settings PNG (`#frame`), and only after the image has
 * decoded — see store-assets/src/README.md for why the PNG is baked rather
 * than a live iframe/DOM.
 *
 * `frameLeft`/`vGap` let a composition push the elbow's vertical run closer
 * to or further from the frame, since a wide settings-page frame (02) has
 * far less clear gutter to work with than a 500px popup frame.
 */
function drawCallouts(targets, pairs, opts = {}) {
  function connect(boxId, targetKey, midXOverride) {
    const box = document.getElementById(boxId).getBoundingClientRect();
    const frame = document.getElementById('frame').getBoundingClientRect();
    const [lx, ly] = targets[targetKey];
    const tx = frame.left + lx;
    const ty = frame.top + ly;
    const startX = box.right;
    const startY = box.top + Math.min(34, box.height / 2);
    // A target east of some other content (a sidebar, a nav rail) needs its
    // elbow's vertical run placed past that content, not in the gutter —
    // otherwise the final horizontal approach cuts straight across it at
    // the target's own height. Per-pair override, since one composition
    // can have both kinds of target.
    const midX = midXOverride != null ? midXOverride
      : opts.midX != null ? opts.midX : frame.left - (opts.vGap || 40);
    const path = `M ${startX} ${startY} L ${midX} ${startY} L ${midX} ${ty} L ${tx - 10} ${ty}`;
    const svg = document.getElementById('wires');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', path);
    p.setAttribute('class', 'wire');
    svg.appendChild(p);
    const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    ring.setAttribute('cx', tx); ring.setAttribute('cy', ty); ring.setAttribute('r', 9);
    ring.setAttribute('class', 'dot-ring');
    svg.appendChild(ring);
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('cx', tx); dot.setAttribute('cy', ty); dot.setAttribute('r', 4);
    dot.setAttribute('class', 'dot');
    svg.appendChild(dot);
  }

  function draw() {
    for (const [boxId, targetKey, midXOverride] of pairs) connect(boxId, targetKey, midXOverride);
  }

  const img = document.getElementById('frame');
  if (img.complete) draw(); else img.addEventListener('load', draw);
}
