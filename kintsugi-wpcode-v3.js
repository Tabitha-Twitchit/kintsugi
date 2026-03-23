/**
 * KINTSUGI SCROLL EFFECT — WPCode Lite Snippet  v2
 * ─────────────────────────────────────────────────
 * Changes in v3:
 *  - reflects many of the actual contents of V2 with some cruft removed
 *  - adds jitter to the crack line.
 *  - enhances width of cracks at many junctions rather than narrowing
 *  - covers artifacting with a circle at junctures
 *  - draws cracks with a circle rather than flat endge, slightly simulating liquid
 *
 * INSTALL:
 *  1. WP Admin → WPCode Lite → Add Snippet → Add Your Custom Code
 *  2. Name: "Kintsugi Crack Effect"
 *  3. Code Type: JavaScript Snippet
 *  4. Location: Footer (Before </body>)
 *  5. Paste this entire file.
 *  6. Smart Conditional Logic → Enable → Page → is → [your page]
 *     OR replace YOUR_PAGE_ID below (hover the page in WP Admin → Pages,
 *     look for post=1234 in the status bar).
 *  7. Activate and Save.
 *
 * THEME COMPATIBILITY:
 *  If the crack is hidden behind a white content wrapper, add this
 *  to Appearance → Customize → Additional CSS:
 *
 *    .wp-site-blocks,
 *    .wp-block-group,
 *    .entry-content,
 *    #content,
 *    .site-content {
 *      background: transparent !important;
 *      position: relative;
 *      z-index: 1;
 *    }
 * ─────────────────────────────────────────────────────────────────
 */

(function () {
  'use strict';

  /* ── Page targeting ──────────────────────────────────────────
   * Delete this block if you use WPCode's Conditional Logic instead.
   */
  var TARGET_PAGE_ID = 'YOUR_PAGE_ID';
  if (
    TARGET_PAGE_ID !== 'YOUR_PAGE_ID' &&
    !document.body.classList.contains('page-id-' + TARGET_PAGE_ID)
  ) { return; }

  /* ── Canvas injection ───────────────────────────────────────── */
  var canvas = document.createElement('canvas');
  canvas.id  = 'kintsugi-bg';
  canvas.style.cssText =
    'position:fixed;inset:0;top:0;left:0;width:100%;height:100%;' +
    'pointer-events:none;z-index:0;display:block;';
  document.body.insertBefore(canvas, document.body.firstChild);

  var ctx = canvas.getContext('2d');

  /* ── Tuneable config ─────────────────────────────────────────
   * Adjust these without touching the algorithm below.
   */
  var CFG = {
    maxDepth:      5,      // recursion depth: 3 sparse · 4 moderate · 5 dense
    tipTarget:     0.50,   // keep crack tip at this fraction of viewport height
    originAbove:   90,     // px above viewport top where the crack begins
    crackHeightMx: 2.4,    // crack world-height as multiple of viewport height
    startXMin:     0.28,   // random origin X range (fraction of width)
    startXRange:   0.44,
    midForkChance: 0.60,   // probability of a mid-branch fork
    subForkChance: 0.30    // extra fork on sub-branches
  };

  /* ── State ──────────────────────────────────────────────────── */
  var W = 0, H = 0;
  var branches    = [];
  var goldGrad    = null;
  var maxProgress = 0;
  var raf         = null;
  var rng         = null;
  var ORIGIN_X    = 0;
  var CRACK_LEN   = 0;
  var SEED        = (Math.random() * 0xFFFFFFF | 0) + 1;

  /* ── Seeded PRNG ─────────────────────────────────────────────── */
  function makeRNG(seed) {
    var s = seed >>> 0;
    return function () {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

/* ── Intersection Boosting ─────────────────────────────────────────
   *
   * Widens a range of points near a given index using guassian envelop
   * pts: the points array to mutate
   * center: index to boost around
   * amount: extra half-width to add at peak
   * spread: how many points on each side the boost covers
   */
  function boostPoints(pts, center, amount, spread){
    var start = Math.max(0, center - spread);
    var end = Math.min(pts.length -1, center + spread);
    for (var i = start; i <= end; i++){
      var dt = (i - center) / spread;
      var gauss = Math.exp(-3.5 * dt *dt); //3.5 gives a tight but small bell
      pts[i].w += amount * gauss;
    }
  }

  /* ── Branch building ─────────────────────────────────────────
   *
   * Produces a polyline of {x, y, w} points where:
   *   w(t) = baseWidth · sin(π·t) · [1 + A·sin(f·t·2π + φ)]
   *
   * sin(π·t) tapers width to zero at both ends of the branch.
   * The sinusoidal modulation creates organic bulges/pinches.
   */
  function buildBranch(x, y, angle, length, depth, maxDepth) {
    var STEP  = 6;
    var baseW = Math.max(0.5, 5.8 - depth * 1.15);
    var wAmp  = 0.30 + rng() * 0.35;
    var wFreq = 1.4  + rng() * 2.8;
    var wPhase= rng() * Math.PI * 2;

    // Precompute sporadic width events for this branch.
    // Each event is a sharp gaussian spike or pinch at a random position
    var jitterEvents = [];
    var nJitter = 2 + Math.floor(rng() * 4); //2-5 events per branch
    for (var j = 0; j < nJitter; j++) {
      var isSpike = rng() > 0.38; //spikes more common than pinches
      jitterEvents.push({
        t: 0.08 + rng() * 0.84, //position along branch, avoid the ends
        amp: isSpike
          ? 0.5 + rng() * 1.1 //spike: widen abruptly
          : -(0.3 + rng() * 0.5), //pinch: narrow abruptly
        decay: 60 + rng() * 180 //higher =  sharper / narrower event
      });
    } 

    var pts      = [{x: x, y: y, w: 0}];
    var cx = x, cy = y, ca = angle, rem = length, traveled = 0;


    //#### THE BIG WHILE LOOP !!!! ####
    while (rem > 2) {
      var step = Math.min(STEP, rem);
      ca  += (rng() - 0.5) * (0.16 + depth * 0.055);
      cx  += Math.cos(ca) * step;
      cy  += Math.sin(ca) * step;
      
      // Boundary Nudge
      // margin: how far from the edge the nudge starts in px
      // strength: how forcefully it corrects, higher is snappier
      var margin = W * -0.10;
      var strength = 0.18;
      if (cx < margin){
        //too left, nudge to the right
        ca += strength * (1 - cx / margin);
      } else if(cx > W - margin) {
        // too right, nudge left
        ca -= strength * (1 - (W - cx) / margin);
      }
      
      // Hard clamp prevents crack leaving the screen
      // cx = Math.max(0, Math.min(W, cx));

      traveled += step;
      rem      -= step;

      var t         = traveled / length;
      var taper     = Math.sin(Math.PI * t);
      var variation = 1 + wAmp * Math.sin(wFreq * t * Math.PI * 2 + wPhase);
      
      // Added jitter calc
      var jitter = 0;
      for (var j = 0; j < jitterEvents.length; j++) {
        var je = jitterEvents[j];
        var dt = t -je.t;
        jitter += je.amp * Math.exp(-je.decay * dt *dt);
      }  
    //   var entryFade = Math.exp(-8 * t); //decays quickly away from branch root
    //   var w = Math.max(0.08, baseW * taper * (variation + jitter) + startBoost * entryFade);
    var w = Math.max(0.08, baseW * taper * (variation + jitter));
      pts.push({x: cx, y: cy, w: w});
    }
    
    var branch = {
      points:  pts,
      depth:   depth,
      angle:   ca,
      endX:    cx,
      endY:    cy,
      pathLen: length,
      children:[],
      pStart:  0,
      pEnd:    1
    };

    if (depth < maxDepth && length > 28) {
      
      //--Primary Forks
      var nForks = depth === 0
        ? 2 + (rng() < 0.55 ? 1 : 0)
        : 1 + (rng() < CFG.subForkChance ? 1 : 0);

      for (var i = 0; i < nForks; i++) {
        var sign = (i % 2 === 0) ? 1 : -1;
        var ba   = ca + sign * (0.38 + rng() * 0.42);
        if (Math.sin(ba) < 0.10) ba += sign * 0.35;
        var bl = length * (0.28 + rng() * 0.40);
        if (bl > 22) {
          // Scale boost by how many forks -- more branches = more pulverization
          var forkBoost = baseW * (0.6 + nForks * 0.25);
          branch.children.push(
            buildBranch(cx, cy, ba, bl, depth + 1, maxDepth));
        }
      }
      // --Mid-branch fork -- smaller boost since these are crack intersections.
      // not primary fracture points, so less material loss 
      if (rng() < CFG.midForkChance && pts.length > 6) {
        var mi = Math.floor(pts.length * (0.30 + rng() * 0.40));
        var mp = pts[mi];
        var fa = ca + (rng() > 0.5 ? 1 : -1) * (0.50 + rng() * 0.62);
        var fl = length * (0.13 + rng() * 0.20);
        // a low value here can result in almost invisibly short branches, creating triangle artifacts
        if (fl > 55) {
          var midBoost = baseW * 0.35;
          branch.children.push(
            buildBranch(mp.x, mp.y, fa, fl, depth + 2, maxDepth)
          );
          // also slightly widen the parent at the mid-fork point
          boostPoints(branch.points, mi, baseW * 0.25, 2)
          var midTipW = branch.points[mi].w;
          branch.children[branch.children.length - 1].points[0].w = midTipW;
        }
      }

      // --Smoothstep tip rewrite, runs AFTER all children are known.
      if (branch.children.length > 0){
        var tipBoost = baseW * (0.5 + branch.children.length * 0.30);
        var tipSpread = 3 + branch.children.length * 2;

        //start the rewrite zone well before the taper collapses to zero
        var startIdx = Math.max(0, branch.points.length - 1- (tipSpread * 3));
        var entryWidth = branch.points[startIdx].w; //natural width before zone
        var peakWidth = entryWidth + tipBoost; //target width at junction
        
        // smoothly rewrite widths from entryWidth up to peakWidth --
        // completely replacing near zero values
        for (var fi = startIdx; fi < branch.points.length; fi++){
          var ft = (fi - startIdx) / Math.max(1, branch.points.length - 1 - startIdx);
          var smooth = ft * ft * (3 - 2 * ft); //smoothstep: slow start slow end
          branch.points[fi].w = entryWidth + (peakWidth - entryWidth) * smooth;
        }

        // Sync all children's first point to actual final tip width
        var finalTipW = branch.points[branch.points.length -1].w;
        for (var ci = 0; ci < branch.children.length; ci++) {
          var child = branch.children[ci];
          // find where child's width naturally stabilizes
          var naturalW= child.points[Math.min(8, child.points.length -1)].w;
          var blendLen = Math.min(12, child.points.length);
          for (var pi = 0; pi < blendLen; pi++){
            var bt = pi / blendLen;
            var smooth = bt * bt * (3 - 2 * bt);
            child.points[pi].w = finalTipW + (naturalW - finalTipW) * smooth;
          }
        }
      }
    }
      //Leaf tips close to zero; fork tips are shaped by smoothstep above
      if (branch.children.length === 0 && pts.length > 1) {
        pts[pts.length -1].w = 0;
      }

    return branch;
  }

  // This function compensates for slight misallignments in the branches by 
  // placing a gradient circle on them to fill the gaps.
  function drawJunctions(progress) {
    for (var i = 0; i < branches.length; i++) {
      var b = branches[i];
      if (b.children.length === 0) continue; //only at fork points
      if (b.pEnd > progress) continue; //only if fully revealed

      var tip = b.points[b.points.length - 1];
      if(!tip) continue;

      //radius matches the local width at the junction
      var r = tip.w; 
      if (r <1) continue;

      ctx.beginPath();
      ctx.arc(tip.x, tip.y, r, 0, Math.PI * 2);
      ctx.fillStyle = goldGrad;
      ctx.fill();
    }
  }

  function totalPathLen(b) {
    var t = b.pathLen;
    for (var i = 0; i < b.children.length; i++) t += totalPathLen(b.children[i]);
    return t;
  }

  function assignProgress(b, cum, total, flat) {
    b.pStart = cum / total;
    cum += b.pathLen;
    b.pEnd = cum / total;
    flat.push(b);
    for (var i = 0; i < b.children.length; i++) {
      cum = assignProgress(b.children[i], cum, total, flat);
    }
    return cum;
  }

  function buildCracks() {
    rng      = makeRNG(SEED);
    branches = [];
    CRACK_LEN = H * CFG.crackHeightMx;
    ORIGIN_X  = W * (CFG.startXMin + rng() * CFG.startXRange);
    var startY = -CFG.originAbove;
    var angle  = Math.PI * 0.5 + (rng() - 0.5) * 0.22;
    var root   = buildBranch(ORIGIN_X, startY, angle, CRACK_LEN, 0, CFG.maxDepth);
    var total  = totalPathLen(root);
    assignProgress(root, 0, total, branches);
  }

  /* ── Gold gradient ───────────────────────────────────────────── */
  function makeGradients() {
    goldGrad = ctx.createLinearGradient(0, 0, W, 0);
    // goldGrad.addColorStop(0.00, '#3A1E00');
    goldGrad.addColorStop(0.10, '#7A4E00');
    goldGrad.addColorStop(0.24, '#B07800');
    // goldGrad.addColorStop(0.40, '#D4A017');
    goldGrad.addColorStop(0.40, '#D4A017');
    goldGrad.addColorStop(0.48, '#FFD700');
    goldGrad.addColorStop(0.49, '#f9f5dc');
    goldGrad.addColorStop(0.53, '#FFD700')
    // goldGrad.addColorStop(0.50, '#FFD700');
    goldGrad.addColorStop(0.60, '#D4A017');
    goldGrad.addColorStop(0.76, '#B07800');
    goldGrad.addColorStop(0.90, '#7A4E00');
    // goldGrad.addColorStop(1.00, '#3A1E00');
  }

  /* ── Smooth normals ──────────────────────────────────────────── */
  function computeNormals(pts) {
    var n  = pts.length;
    var ns = [];
    for (var i = 0; i < n; i++) {
      var dx, dy;
      if      (i === 0)   { dx = pts[1].x - pts[0].x;     dy = pts[1].y - pts[0].y; }
      else if (i === n-1) { dx = pts[n-1].x - pts[n-2].x; dy = pts[n-1].y - pts[n-2].y; }
      else                { dx = pts[i+1].x - pts[i-1].x; dy = pts[i+1].y - pts[i-1].y; }
      var len = Math.sqrt(dx*dx + dy*dy) || 1;
      ns.push({x: -dy / len, y: dx / len});
    }
    return ns;
  }

  /* ── Draw one branch as polygon ──────────────────────────────
   *
   * Four layers, all polygon-filled (no lineCap joints):
   *  0. Dark fracture  (+2.2 px, near-black)
   *  1. Amber underglow (+0.7 px, warm, blurred)
   *  2. Gold body       (exact width, metallic gradient)
   *  3. Specular        (20% of width, bright champagne)
   */
  function drawBranch(branch, bp) {
    var pts = branch.points;
    if (pts.length < 2) return;

    var totalPts  = pts.length;
    var revealIdx = bp >= 1
      ? totalPts
      : Math.max(2, Math.floor(bp * totalPts));

    var revealed = pts.slice(0, revealIdx);

    if (bp < 1 && revealIdx < totalPts) {
      var frac = (bp * totalPts) - Math.floor(bp * totalPts);
      var p0   = pts[revealIdx - 1];
      var p1   = pts[revealIdx];
      revealed.push({
        x: p0.x + (p1.x - p0.x) * frac,
        y: p0.y + (p1.y - p0.y) * frac,
        w: Math.max(0, p0.w + (p1.w - p0.w) * frac)
      });
    }

    if (revealed.length < 2) return;

    var norms = computeNormals(revealed);
    var n     = revealed.length;

    /* Build flat left/right edge arrays (alternating xb,y pairs) */
    function edgeArrays(extra, scale) {
      scale = (scale == null) ? 1 : scale;
      var L = [], R = [];
      for (var i = 0; i < n; i++) {
        var p = revealed[i], nr = norms[i];
        var w = p.w * scale + (extra || 0);
        L.push(p.x - nr.x * w, p.y - nr.y * w);
        R.push(p.x + nr.x * w, p.y + nr.y * w);
      }
      return {L: L, R: R};
    }

    function fillPoly(L, R, style, blurColor) {
      ctx.beginPath();
      ctx.moveTo(L[0], L[1]);
      for (var i = 2; i < L.length; i += 2) ctx.lineTo(L[i], L[i+1]);
      for (var i = R.length - 2; i >= 0; i -= 2) ctx.lineTo(R[i], R[i+1]);
      ctx.closePath();
      ctx.fillStyle = style;
      if (blurColor) { ctx.shadowColor = blurColor; ctx.shadowBlur = 9; }
      ctx.fill();
      if (blurColor) ctx.shadowBlur = 0;
    }
    // Removed original outlines and sharp white highlight as they detract from realism 

    // var e0 = edgeArrays(2.2);
    // fillPoly(e0.L, e0.R, 'rgba(12,4,0,0.72)');

    // var e1 = edgeArrays(0.7);
    // fillPoly(e1.L, e1.R, 'rgba(155,72,0,0.50)', 'rgba(200,130,0,0.45)');

    // var e3 = edgeArrays(0, 0.20);
    // fillPoly(e3.L, e3.R, 'rgba(255,252,200,0.72)');
    
    var e2 = edgeArrays(0);
    fillPoly(e2.L, e2.R, goldGrad);

    // Round leading edge to make it draw as a "drop" of gold
    var tip = revealed[revealed.length - 1];
    if (tip.w > 0){
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, tip.w, 0, Math.PI * 2);
      ctx.fillStyle = goldGrad;
      ctx.fill();
    }
  }

  /* ── Camera ──────────────────────────────────────────────────── */
  function tipWorldY(progress) {
    if (!branches.length) return -CFG.originAbove;
    var trunk = branches[0];
    var bp    = Math.min(1, Math.max(0,
      (progress - trunk.pStart) / Math.max(1e-5, trunk.pEnd - trunk.pStart)
    ));
    var idx = Math.min(trunk.points.length - 1, Math.floor(bp * trunk.points.length));
    return trunk.points[idx] ? trunk.points[idx].y : -CFG.originAbove;
  }

  function cameraOffsetY(ty) {
    return Math.max(0, ty - H * CFG.tipTarget);
  }

  /* ── Render ───────────────────────────────────────────────────── */
  function render(progress) {
    ctx.clearRect(0, 0, W, H);
    if (!branches.length || progress <= 0) return;

    var ty  = tipWorldY(progress);
    var cam = cameraOffsetY(ty);

    ctx.save();
    ctx.translate(0, -cam);

    for (var i = 0; i < branches.length; i++) {
      var b  = branches[i];
      if (b.pStart >= progress) continue;
      var bp = Math.min(1, (progress - b.pStart) / Math.max(1e-5, b.pEnd - b.pStart));
      if (bp > 0) drawBranch(b, bp);
    }

    drawJunctions(progress);

    ctx.restore();
  }

  /* ── Scroll sync ─────────────────────────────────────────────── */
  function getScrollProgress() {
    var max = document.documentElement.scrollHeight - window.innerHeight;
    return max > 0 ? Math.min(1, window.scrollY / max) : 0;
  }

  function onScroll() {
    var p = getScrollProgress();
    if (p <= maxProgress) return;   /* one-way ratchet */
    maxProgress = p;
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(function () { render(maxProgress); });
  }

  /* ── Resize ───────────────────────────────────────────────────── */
  function resize() {
    W = canvas.width  = window.innerWidth;
    H = canvas.height = window.innerHeight;
    buildCracks();
    makeGradients();
    render(maxProgress);
  }

  var resizeTimer;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 200);
  });

  window.addEventListener('scroll', onScroll, {passive: true});
  resize();

  /* ── TROUBLESHOOTING ─────────────────────────────────────────────
   *
   * Crack hidden by theme? Add to Appearance → Customize → Additional CSS:
   *   .wp-site-blocks, .wp-block-group, .entry-content,
   *   #content, .site-content {
   *     background: transparent !important;
   *     position: relative;
   *     z-index: 1;
   *   }
   *
   * Nothing appears? Open DevTools → Console, check for errors.
   *   Confirm body has class page-id-{YOUR_ID}.
   *
   * Crack appears on all pages?
   *   Use WPCode Conditional Logic, or set TARGET_PAGE_ID above.
   *
   * Want the crack denser/sparser?
   *   Change CFG.maxDepth: 3 = sparse, 4 = moderate, 5 = dense.
   *
   * Want the tip higher/lower on screen?
   *   Change CFG.tipTarget: 0.40 = tip near top-half, 0.60 = lower.
   * ─────────────────────────────────────────────────────────────── */

}());
