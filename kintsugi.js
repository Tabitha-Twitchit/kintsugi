/**
 * kintsugi.js — Scroll-driven gold crack effect
 * ─────────────────────────────────────────────
 * Drop this file alongside your HTML and load it with:
 *   <script src="kintsugi.js"></script>
 *
 * The script injects its own canvas element and wires up all
 * scroll and resize listeners automatically. No HTML changes needed.
 *
 * For the WordPress/WPCode version of this script, see the
 * WPCode snippet — the logic is identical but uses var throughout
 * for maximum compatibility with older WordPress environments.
 */

(function () {
  'use strict';

  /* ══════════════════════════════════════════════════════════════
     TUNEABLE CONFIG
     Adjust these values to change the look without touching
     the algorithm below.
     ══════════════════════════════════════════════════════════════ */
  const CFG = {
    maxDepth:      5,     // Crack recursion depth. 3 = sparse, 4 = moderate, 5 = dense.
    tipTarget:     0.50,  // Crack tip is held at this fraction of viewport height (0–1).
    originAbove:   90,    // Pixels above the viewport top where the crack begins.
    crackHeightMx: 2.4,   // Crack world-height as a multiple of viewport height.
    startXMin:     0.28,  // Left bound of the random origin X zone (fraction of width).
    startXRange:   0.44,  // Width of the random origin X zone (fraction of width).
    midForkChance: 0.60,  // Probability (0–1) of a mid-branch fork on any branch.
    subForkChance: 0.30,  // Probability of an extra fork on sub-branches.
  };

  /* ══════════════════════════════════════════════════════════════
     CANVAS INJECTION
     Creates the canvas and inserts it as the first element in
     <body>, placing it behind all page content.
     ══════════════════════════════════════════════════════════════ */
  const canvas = document.createElement('canvas');
  canvas.id = 'kintsugi-bg';
  canvas.style.cssText = [
    'position: fixed',
    'inset: 0',
    'width: 100%',
    'height: 100%',
    'pointer-events: none',
    'z-index: 0',
    'display: block',
  ].join('; ');
  document.body.insertBefore(canvas, document.body.firstChild);

  const ctx = canvas.getContext('2d');

  /* ══════════════════════════════════════════════════════════════
     STATE
     All mutable runtime values live here.
     ══════════════════════════════════════════════════════════════ */
  let W = 0;             // Viewport width in pixels
  let H = 0;             // Viewport height in pixels
  let branches  = [];    // Flat array of all generated branch objects
  let goldGrad  = null;  // The metallic horizontal gradient, recreated on resize
  let maxProgress = 0;   // One-way ratchet: only ever increases with scroll
  let raf       = null;  // requestAnimationFrame ticket, used to avoid duplicate draws
  let rng       = null;  // Seeded random number generator instance
  let ORIGIN_X  = 0;     // Random X start position, fixed per page load
  let CRACK_LEN = 0;     // Total world-space crack length

  // SEED is generated once on load using true randomness, giving a different
  // crack pattern each page load while keeping it stable during that session.
  const SEED = (Math.random() * 0xFFFFFFF | 0) + 1;

  /* ══════════════════════════════════════════════════════════════
     SEEDED PRNG  (Linear Congruential Generator)
     Returns a function that produces the same sequence of numbers
     for the same seed. This makes the crack geometry reproducible:
     resize the window and the crack rebuilds identically.
     ══════════════════════════════════════════════════════════════ */
  function makeRNG(seed) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /* ══════════════════════════════════════════════════════════════
     BOOST POINTS
     Widens a range of points in a pts array using a Gaussian
     (bell curve) centred at a given index. Used to swell the
     crack at junction and mid-fork points.

     pts    — the points array to mutate in place
     center — index of the peak of the bell
     amount — extra half-width to add at the peak
     spread — how many points on each side the boost covers
     ══════════════════════════════════════════════════════════════ */
  function boostPoints(pts, center, amount, spread) {
    const start = Math.max(0, center - spread);
    const end   = Math.min(pts.length - 1, center + spread);
    for (let i = start; i <= end; i++) {
      const dt    = (i - center) / spread;
      const gauss = Math.exp(-3.5 * dt * dt); // 3.5 = tight but smooth bell
      pts[i].w += amount * gauss;
    }
  }

  /* ══════════════════════════════════════════════════════════════
     BUILD BRANCH  (recursive)
     Generates one branch as a polyline of {x, y, w} points.

     Width at each point:
       w(t) = baseW · sin(π·t) · [1 + A·sin(f·t·2π + φ)] + jitter(t)

     sin(π·t)         — tapers width to zero at both ends
     sinusoidal term  — organic bulges and pinches along the length
     jitter(t)        — sharp Gaussian spikes/pinches at random positions

     After building the point array, children are recursively
     constructed and the tip zone is rewritten with a smoothstep
     curve so branches arrive at junctions gradually wide rather
     than pinching to a point.
     ══════════════════════════════════════════════════════════════ */
  function buildBranch(x, y, angle, length, depth, maxDepth) {
    const STEP   = 6;  // World-space pixels between each point
    const baseW  = Math.max(0.5, 5.8 - depth * 1.15); // Thinner at greater depth

    // Width modulation parameters — unique per branch
    const wAmp   = 0.30 + rng() * 0.35;
    const wFreq  = 1.4  + rng() * 2.8;
    const wPhase = rng() * Math.PI * 2;

    // Jitter events: sharp Gaussian spikes or pinches at random positions.
    // Spikes widen the crack abruptly; pinches narrow it. Together they
    // give the irregular, stress-fracture quality of real broken ceramic.
    const jitterEvents = [];
    const nJitter = 2 + Math.floor(rng() * 4); // 2–5 events per branch
    for (let j = 0; j < nJitter; j++) {
      const isSpike = rng() > 0.38; // spikes are more common than pinches
      jitterEvents.push({
        t:     0.08 + rng() * 0.84,                     // position along branch (avoid very ends)
        amp:   isSpike ? 0.5 + rng() * 1.1              // spike: widen abruptly
                       : -(0.3 + rng() * 0.5),          // pinch: narrow abruptly
        decay: 60 + rng() * 180,                         // higher = sharper, narrower event
      });
    }

    // Build the centre-line point array
    const pts = [{ x, y, w: 0 }]; // First point always starts at zero width
    let cx = x, cy = y, ca = angle, rem = length, traveled = 0;

    while (rem > 2) {
      const step = Math.min(STEP, rem);

      // Angular drift: small random turn at each step creates the jagged,
      // organic path. Deeper branches drift more, giving sub-cracks a more
      // irregular quality than the main spine.
      ca += (rng() - 0.5) * (0.16 + depth * 0.055);
      cx += Math.cos(ca) * step;
      cy += Math.sin(ca) * step;

      // Boundary nudge: when the crack approaches the viewport edge, apply
      // a gentle corrective force steering it back toward the interior.
      // A negative margin intentionally allows slight off-screen travel.
      const margin   = W * -0.10;
      const strength = 0.18;
      if (cx < margin) {
        ca += strength * (1 - cx / margin);
      } else if (cx > W - margin) {
        ca -= strength * (1 - (W - cx) / margin);
      }

      traveled += step;
      rem      -= step;

      const t         = traveled / length;
      const taper     = Math.sin(Math.PI * t);
      const variation = 1 + wAmp * Math.sin(wFreq * t * Math.PI * 2 + wPhase);

      // Sum all jitter contributions at this t position
      let jitter = 0;
      for (const je of jitterEvents) {
        const dt = t - je.t;
        jitter += je.amp * Math.exp(-je.decay * dt * dt);
      }

      const w = Math.max(0.08, baseW * taper * (variation + jitter));
      pts.push({ x: cx, y: cy, w });
    }

    // Assemble the branch object
    const branch = {
      points:   pts,
      depth,
      angle:    ca,
      endX:     cx,
      endY:     cy,
      pathLen:  length,
      children: [],
      pStart:   0,
      pEnd:     1,
    };

    if (depth < maxDepth && length > 28) {

      // ── Primary forks at the branch end ──────────────────────
      const nForks = depth === 0
        ? 2 + (rng() < 0.55 ? 1 : 0)
        : 1 + (rng() < CFG.subForkChance ? 1 : 0);

      for (let i = 0; i < nForks; i++) {
        const sign = (i % 2 === 0) ? 1 : -1;
        let ba = ca + sign * (0.38 + rng() * 0.42);
        if (Math.sin(ba) < 0.10) ba += sign * 0.35; // prevent near-horizontal forks
        const bl = length * (0.28 + rng() * 0.40);
        if (bl > 22) {
          branch.children.push(buildBranch(cx, cy, ba, bl, depth + 1, maxDepth));
        }
      }

      // ── Mid-branch fork ───────────────────────────────────────
      // Spawns from a random point along the branch rather than the tip.
      // Represents cracks that intersect rather than primary fracture points,
      // so the junction boost is smaller.
      if (rng() < CFG.midForkChance && pts.length > 6) {
        const mi = Math.floor(pts.length * (0.30 + rng() * 0.40));
        const mp = pts[mi];
        let fa = ca + (rng() > 0.5 ? 1 : -1) * (0.50 + rng() * 0.62);
        const fl = length * (0.13 + rng() * 0.20);
        // Minimum length prevents nearly-invisible spike artifacts
        if (fl > 55) {
          branch.children.push(buildBranch(mp.x, mp.y, fa, fl, depth + 2, maxDepth));
          // Slightly widen the parent at the mid-fork point
          boostPoints(branch.points, mi, baseW * 0.25, 2);
          // Sync the child's first point to the boosted parent width
          const midTipW = branch.points[mi].w;
          branch.children[branch.children.length - 1].points[0].w = midTipW;
        }
      }

      // ── Smoothstep tip rewrite ────────────────────────────────
      // Runs after ALL children are known so branch.children.length is final.
      // Replaces the naturally-tapering tip zone with a smooth curve that
      // widens toward the junction — mimicking how stress concentrates
      // material loss at fracture points. Without this, the parent branch
      // pinches to near-zero and then abruptly flares, creating a diamond artifact.
      if (branch.children.length > 0) {
        const tipBoost  = baseW * (0.5 + branch.children.length * 0.30);
        const tipSpread = 3 + branch.children.length * 2;

        // Start the rewrite far enough back to catch the branch before
        // the sin(π·t) taper has collapsed the width to near-zero
        const startIdx   = Math.max(0, branch.points.length - 1 - (tipSpread * 3));
        const entryWidth = branch.points[startIdx].w;
        const peakWidth  = entryWidth + tipBoost;

        for (let fi = startIdx; fi < branch.points.length; fi++) {
          const ft     = (fi - startIdx) / Math.max(1, branch.points.length - 1 - startIdx);
          const smooth = ft * ft * (3 - 2 * ft); // smoothstep: slow start, slow end
          branch.points[fi].w = entryWidth + (peakWidth - entryWidth) * smooth;
        }

        // Blend each child's entry zone from the actual post-rewrite tip width
        // down to its natural width. This prevents a mismatch where the junction
        // circle radius and the child polygon's opening width disagree.
        const finalTipW = branch.points[branch.points.length - 1].w;
        for (const child of branch.children) {
          const naturalW = child.points[Math.min(8, child.points.length - 1)].w;
          const blendLen = Math.min(12, child.points.length);
          for (let pi = 0; pi < blendLen; pi++) {
            const bt     = pi / blendLen;
            const smooth = bt * bt * (3 - 2 * bt);
            child.points[pi].w = finalTipW + (naturalW - finalTipW) * smooth;
          }
        }
      }
    }

    // Leaf branches (no children) close cleanly to zero width.
    // Fork branches have their tip shaped by the smoothstep above.
    if (branch.children.length === 0 && pts.length > 1) {
      pts[pts.length - 1].w = 0;
    }

    return branch;
  }

  /* ══════════════════════════════════════════════════════════════
     TREE UTILITIES
     ══════════════════════════════════════════════════════════════ */

  // Recursively sums the path lengths of a branch and all its descendants.
  // Used to calculate the total scroll distance budget for the whole crack.
  function totalPathLen(b) {
    let t = b.pathLen;
    for (const c of b.children) t += totalPathLen(c);
    return t;
  }

  // Depth-first traversal that assigns pStart/pEnd scroll progress values
  // to every branch, weighted by path length. The main trunk reveals first,
  // then branches sprout in DFS order as scroll progresses.
  function assignProgress(b, cum, total, flat) {
    b.pStart = cum / total;
    cum += b.pathLen;
    b.pEnd = cum / total;
    flat.push(b);
    for (const c of b.children) cum = assignProgress(c, cum, total, flat);
    return cum;
  }

  /* ══════════════════════════════════════════════════════════════
     BUILD CRACKS
     The orchestrator. Sets up world-space dimensions from the
     current viewport, seeds the RNG, fires buildBranch for the
     root, then distributes scroll progress across the tree.
     ══════════════════════════════════════════════════════════════ */
  function buildCracks() {
    rng       = makeRNG(SEED);
    branches  = [];
    CRACK_LEN = H * CFG.crackHeightMx;
    ORIGIN_X  = W * (CFG.startXMin + rng() * CFG.startXRange);

    const startY = -CFG.originAbove; // Above the viewport — crack arrives from off-screen
    const angle  = Math.PI * 0.5 + (rng() - 0.5) * 0.22; // Near-vertical with slight random tilt

    const root  = buildBranch(ORIGIN_X, startY, angle, CRACK_LEN, 0, CFG.maxDepth);
    const total = totalPathLen(root);
    assignProgress(root, 0, total, branches);
  }

  /* ══════════════════════════════════════════════════════════════
     METALLIC GOLD GRADIENT
     A horizontal gradient spanning the full canvas width. Because
     all drawing uses this single gradient, each segment gets a
     different slice of the colour range depending on its X position,
     simulating light reflecting across a curved metallic surface.
     ══════════════════════════════════════════════════════════════ */
  function makeGradients() {
    goldGrad = ctx.createLinearGradient(0, 0, W, 0);
    goldGrad.addColorStop(0.10, '#7A4E00');
    goldGrad.addColorStop(0.24, '#B07800');
    goldGrad.addColorStop(0.40, '#D4A017');
    goldGrad.addColorStop(0.48, '#FFD700');
    goldGrad.addColorStop(0.49, '#f9f5dc'); // Narrow bright specular highlight
    goldGrad.addColorStop(0.53, '#FFD700');
    goldGrad.addColorStop(0.60, '#D4A017');
    goldGrad.addColorStop(0.76, '#B07800');
    goldGrad.addColorStop(0.90, '#7A4E00');
  }

  /* ══════════════════════════════════════════════════════════════
     COMPUTE NORMALS
     For each point in a polyline, calculates a unit vector
     perpendicular to the direction of travel. These normals are
     used to offset the centre-line left and right by the width
     value at each point, producing the polygon edges.

     Uses central differences (neighbours) for interior points
     and forward/backward differences at the ends.
     ══════════════════════════════════════════════════════════════ */
  function computeNormals(pts) {
    const n  = pts.length;
    const ns = [];
    for (let i = 0; i < n; i++) {
      let dx, dy;
      if      (i === 0)   { dx = pts[1].x - pts[0].x;     dy = pts[1].y - pts[0].y; }
      else if (i === n-1) { dx = pts[n-1].x - pts[n-2].x; dy = pts[n-1].y - pts[n-2].y; }
      else                { dx = pts[i+1].x - pts[i-1].x; dy = pts[i+1].y - pts[i-1].y; }
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      ns.push({ x: -dy / len, y: dx / len });
    }
    return ns;
  }

  /* ══════════════════════════════════════════════════════════════
     DRAW BRANCH
     Renders one branch as a filled polygon onto the canvas.
     Takes a branch object and bp (branch progress, 0–1) which
     controls how much of the branch is currently revealed.

     The polygon is built from left/right edge arrays derived
     from the centre-line points and their normals. A filled
     circle at the leading point rounds the flat closing edge
     so the crack draws with a liquid, droplet-like tip.
     ══════════════════════════════════════════════════════════════ */
  function drawBranch(branch, bp) {
    const pts = branch.points;
    if (pts.length < 2) return;

    // Slice the revealed portion of the point array
    const totalPts  = pts.length;
    const revealIdx = bp >= 1
      ? totalPts
      : Math.max(2, Math.floor(bp * totalPts));

    let revealed = pts.slice(0, revealIdx);

    // Sub-pixel interpolation for the leading point — smooths the
    // reveal animation so the tip advances continuously rather than
    // jumping one STEP (6px) at a time
    if (bp < 1 && revealIdx < totalPts) {
      const frac = (bp * totalPts) - Math.floor(bp * totalPts);
      const p0   = pts[revealIdx - 1];
      const p1   = pts[revealIdx];
      revealed = [...revealed, {
        x: p0.x + (p1.x - p0.x) * frac,
        y: p0.y + (p1.y - p0.y) * frac,
        w: Math.max(0, p0.w + (p1.w - p0.w) * frac),
      }];
    }

    if (revealed.length < 2) return;

    const norms = computeNormals(revealed);
    const n     = revealed.length;

    // Build flat left/right edge coordinate arrays (interleaved x, y pairs)
    function edgeArrays(extra = 0, scale = 1) {
      const L = [], R = [];
      for (let i = 0; i < n; i++) {
        const p  = revealed[i];
        const nr = norms[i];
        const w  = p.w * scale + extra;
        L.push(p.x - nr.x * w, p.y - nr.y * w);
        R.push(p.x + nr.x * w, p.y + nr.y * w);
      }
      return { L, R };
    }

    // Trace L forward, R backward, close — produces a single filled polygon
    function fillPoly(L, R, style) {
      ctx.beginPath();
      ctx.moveTo(L[0], L[1]);
      for (let i = 2; i < L.length; i += 2) ctx.lineTo(L[i], L[i + 1]);
      for (let i = R.length - 2; i >= 0; i -= 2) ctx.lineTo(R[i], R[i + 1]);
      ctx.closePath();
      ctx.fillStyle = style;
      ctx.fill();
    }

    // Gold body polygon
    const { L, R } = edgeArrays(0, 1);
    fillPoly(L, R, goldGrad);

    // Round leading cap: a circle at the tip point replaces the flat
    // closing edge with a semicircular, liquid-droplet leading shape
    const tip = revealed[revealed.length - 1];
    if (tip.w > 0) {
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, tip.w, 0, Math.PI * 2);
      ctx.fillStyle = goldGrad;
      ctx.fill();
    }
  }

  /* ══════════════════════════════════════════════════════════════
     DRAW JUNCTIONS
     Places a filled circle at the tip of every fully-revealed
     fork branch. This covers the small geometric gap that forms
     where the parent polygon's closing edge and the children's
     opening edges meet — an unavoidable artefact of drawing
     separate polygons that share a single endpoint.
     ══════════════════════════════════════════════════════════════ */
  function drawJunctions(progress) {
    for (const b of branches) {
      if (b.children.length === 0) continue; // Only at fork points
      if (b.pEnd > progress) continue;       // Only when fully revealed

      const tip = b.points[b.points.length - 1];
      if (!tip) continue;

      const r = tip.w;
      if (r < 1) continue;

      ctx.beginPath();
      ctx.arc(tip.x, tip.y, r, 0, Math.PI * 2);
      ctx.fillStyle = goldGrad;
      ctx.fill();
    }
  }

  /* ══════════════════════════════════════════════════════════════
     CAMERA
     Computes a vertical offset so the crack tip stays pinned at
     CFG.tipTarget fraction of the viewport once it reaches that
     depth. Below that threshold, the canvas is untransformed.
     ══════════════════════════════════════════════════════════════ */
  function tipWorldY(progress) {
    if (!branches.length) return -CFG.originAbove;
    const trunk = branches[0];
    const bp    = Math.min(1, Math.max(0,
      (progress - trunk.pStart) / Math.max(1e-5, trunk.pEnd - trunk.pStart)
    ));
    const idx = Math.min(trunk.points.length - 1, Math.floor(bp * trunk.points.length));
    return trunk.points[idx] ? trunk.points[idx].y : -CFG.originAbove;
  }

  function cameraOffsetY(ty) {
    return Math.max(0, ty - H * CFG.tipTarget);
  }

  /* ══════════════════════════════════════════════════════════════
     RENDER
     Clears the canvas, applies the camera transform, then draws
     every branch that has started revealing, followed by junction
     circles. Called via requestAnimationFrame on each scroll tick.
     ══════════════════════════════════════════════════════════════ */
  function render(progress) {
    ctx.clearRect(0, 0, W, H);
    if (!branches.length || progress <= 0) return;

    const ty  = tipWorldY(progress);
    const cam = cameraOffsetY(ty);

    ctx.save();
    ctx.translate(0, -cam);

    for (const b of branches) {
      if (b.pStart >= progress) continue;
      const bp = Math.min(1, (progress - b.pStart) / Math.max(1e-5, b.pEnd - b.pStart));
      if (bp > 0) drawBranch(b, bp);
    }

    drawJunctions(progress);
    ctx.restore();
  }

  /* ══════════════════════════════════════════════════════════════
     SCROLL SYNC
     Reads scroll position as a 0–1 progress value and updates
     the one-way ratchet. The crack never retracts — only the
     high-water mark of scroll progress drives the render.
     ══════════════════════════════════════════════════════════════ */
  function getScrollProgress() {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    return max > 0 ? Math.min(1, window.scrollY / max) : 0;
  }

  function onScroll() {
    const p = getScrollProgress();
    if (p <= maxProgress) return; // One-way ratchet: never go backward

    maxProgress = p;

    // Update the demo progress bar if present
    const bar = document.getElementById('progress-bar');
    if (bar) bar.style.width = `${p * 100}%`;

    // Schedule a draw on the next animation frame,
    // cancelling any pending frame to avoid queuing duplicates
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => render(maxProgress));
  }

  /* ══════════════════════════════════════════════════════════════
     RESIZE
     Rebuilds everything when the viewport changes size.
     The crack geometry is deterministic from the seed, so it
     always rebuilds identically for the same seed and dimensions.
     Debounced 200ms to avoid thrashing during drag-resize.
     ══════════════════════════════════════════════════════════════ */
  function resize() {
    W = canvas.width  = window.innerWidth;
    H = canvas.height = window.innerHeight;
    buildCracks();
    makeGradients();
    render(maxProgress);
  }

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 200);
  });

  /* ══════════════════════════════════════════════════════════════
     SCROLL CUE
     Hides the "Scroll ↓" indicator on first scroll if present.
     ══════════════════════════════════════════════════════════════ */
  const cue = document.getElementById('scroll-cue');
  if (cue) {
    window.addEventListener('scroll', () => {
      cue.style.opacity = '0';
    }, { once: true, passive: true });
  }

  /* ══════════════════════════════════════════════════════════════
     BOOT
     ══════════════════════════════════════════════════════════════ */
  window.addEventListener('scroll', onScroll, { passive: true });
  resize();

}());
