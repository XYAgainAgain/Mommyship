/* CSS-animated pictures, because Firefox queues a WebGL canvas, even a worker's, behind the 3D view's shader compiles for seconds */
(function () {
  var TAU = Math.PI * 2, LAYERS = 6, LAPS = 7, STARS = 3000, NEAR = 0.18, FULL = 1.3, FAR = 1.9, LAND = 1500, COAST = 350, LEFT = 0.9, DISK = 450; // NEAR, FULL, and FAR are layer scales; LAND and COAST, ms; LEFT, a share of the flight; DISK, world units
  /* r, g, b, weight; mirrors warp-bg.js */
  var PALETTE = [[255, 255, 255, 5], [220, 230, 255, 2], [170, 191, 255, 1], [255, 244, 232, 2], [255, 237, 151, 1.5], [255, 196, 107, 1], [255, 154, 92, 0.5]];

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function smooth(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function mix(a, b, t) { return a + (b - a) * t; }
  function canvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    /* Plain memory, which reaches the screen while Firefox's graphics process is busy */
    return { c: c, x: c.getContext('2d', { willReadFrequently: true }) };
  }
  function copy(from) {
    var to = canvas(from.width, from.height);
    to.x.drawImage(from, 0, 0);
    return to.c;
  }
  function element(name, parent) {
    var el = document.createElement('div');
    el.className = name;
    return parent.appendChild(el);
  }

  function pickColor() {
    var roll = Math.random() * 13, i = 0;
    while (roll > PALETTE[i][3] && i < 6) roll -= PALETTE[i++][3];
    return 'rgb(' + PALETTE[i].slice(0, 3).map(function (v) { return mix(255, v, 0.4); }) + ')';
  }
  /* [angle, z, width, brightness, color] */
  function starList(count, hot) {
    return Array.from({ length: count }, function () {
      var z = 0.1 + 0.9 * Math.random(), roll = Math.random(), big = roll < 0.55 ? 1 : roll < 0.85 ? 1.5 : 2.3;
      return [Math.random() * TAU, z, Math.min(big * 12 * (z * 0.55 + 0.45), 26) * 0.38, hot ? 0.6 + Math.random() : 0.3 + 1.2 * Math.random(), hot ? 'rgb(255,210,230)' : pickColor()];
    });
  }
  /* size: CSS px. k: pixels per CSS px. The fragment shader in arrive-streaks.js mirrors the strokes. */
  function brush(size, k) {
    var x = canvas(size * k, size * k).x;
    x.globalCompositeOperation = 'lighter';
    x.lineCap = 'round';
    return function (ang, from, to, side, width, alpha, color) {
      if (ang === undefined) return x.canvas;
      var cs = Math.cos(ang) * k, sn = Math.sin(ang) * k;
      x.setTransform(cs, sn, -sn, cs, size * k / 2, size * k / 2);
      x.strokeStyle = color;
      x.beginPath();
      x.moveTo(from, side);
      x.lineTo(to, side);
      x.globalAlpha = Math.min(alpha * 0.15, 1);
      x.lineWidth = width;
      x.stroke();
      x.globalAlpha = Math.min(alpha, 1);
      x.lineWidth = Math.max(width * 0.32, 1);
      x.stroke();
    };
  }
  function streakLines(size, stars, long, beams) {
    var half = size / 2, lines = stars.map(function (s) { return [s[0], Math.max(s[1] * half - long * (s[1] * 0.85 + 0.15), s[1] * half * 0.2), s[1] * half, 0, s[2], s[3], s[4]]; });
    for (var b = 0; b < beams; b++) {
      var way = Math.random() * TAU, at = mix(0.45, 0.95, Math.random()) * half, spread = 0.1 * at;
      for (var k = 0; k < 36; k++) {
        var end = at + (Math.random() - 0.5) * spread * 2;
        lines.push([way, end - long * 0.8, end, (Math.random() + Math.random() - 1) * spread, 5, 0.3, 'rgb(255,255,255)']);
      }
    }
    return lines;
  }
  function streakPicture(size, lines) {
    var put = brush(size, 1);
    lines.forEach(function (l) { put.apply(null, l); });
    return put();
  }
  function pointPicture(size, stars) {
    var put = brush(size, 0.5);
    stars.forEach(function (s) { put(s[0], s[1] * size / 2 - s[2] * 0.7, s[1] * size / 2, 0, s[2] * 0.8, s[3], s[4]); });
    return put();
  }

  function noise() {
    var lattice = new Float32Array(4096).map(Math.random);
    return function (x, y) {
      var ix = Math.floor(x), iy = Math.floor(y), u = smooth(0, 1, x - ix), v = smooth(0, 1, y - iy);
      function at(a, b) { return lattice[((b & 63) << 6) | (a & 63)]; }
      return mix(mix(at(ix, iy), at(ix + 1, iy), u), mix(at(ix, iy + 1), at(ix + 1, iy + 1), u), v);
    };
  }
  /* Ring averages of galaxy-light.webp, brightened to the clouds' level: radius, r, g, b */
  var GALAXY = [[0, 236, 178, 150], [0.12, 228, 154, 140], [0.24, 212, 140, 175], [0.38, 160, 103, 184], [0.55, 124, 80, 180], [0.75, 90, 64, 165], [1, 120, 65, 154]];
  var BLOOM = [205, 62, 140], ICE = [75, 95, 195];
  function galaxyColor(r, f) {
    var i = 0;
    while (i < GALAXY.length - 2 && r > GALAXY[i + 1][0]) i++;
    var a = GALAXY[i], b = GALAXY[i + 1], t = clamp((r - a[0]) / (b[0] - a[0]), 0, 1), out = smooth(0.3, 0.6, r);
    return [0, 1, 2].map(function (k) { return mix(mix(mix(a[k + 1], b[k + 1], t), BLOOM[k], out * smooth(0.52, 0.66, f)), ICE[k], out * smooth(0.46, 0.34, f)); });
  }
  /* Each paint returns [r, g, b, alpha] from radius, noise, glow, and galaxy color */
  function clouds(paints) {
    var N = 128, n = noise(), hue = noise(), pictures = paints.map(function () { var s = canvas(N, N); return { s: s, px: s.x.createImageData(N, N) }; }), i = 0;
    for (var y = 0; y < N; y++) for (var x = 0; x < N; x++, i += 4) {
      var dx = (x + 0.5) / N * 2 - 1, dy = (y + 0.5) / N * 2 - 1, r = Math.hypot(dx, dy);
      if (r >= 1) continue;
      var turn = -4.5 * Math.pow(1 - r, 1.5), cs = Math.cos(turn), sn = Math.sin(turn), a = (dx * cs - dy * sn) * 3 + 20, b = (dx * sn + dy * cs) * 3 + 20;
      var f = n(a, b) * 0.55 + n(a * 2.1, b * 2.1) * 0.3 + n(a * 4.3, b * 4.3) * 0.15, glow = smooth(0.95, 0.3, r + (f - 0.5) * 0.9), color = paints.length > 1 && galaxyColor(r, hue(a * 0.8, b * 0.8));
      for (var k = 0; k < paints.length; k++) pictures[k].px.data.set(paints[k](r, f, glow, color), i);
    }
    return pictures.map(function (p) { p.s.x.putImageData(p.px, 0, 0); return p.s.c; });
  }
  function warpCloud(r, f, glow) {
    var hot = smooth(0.35, 0.95, glow);
    return [mix(50, 236, hot), mix(52, 236, hot), mix(190, 244, hot), 255 * glow];
  }
  function darkCloud(r, f) { return [24, 24, 58, 255 * smooth(0.42, 0.9, f) * smooth(1, 0.5, r) * smooth(0, 0.3, r) * 0.7]; }
  function galaxyCloud(reach) {
    return function (r, f, glow, color) { return color.concat(255 * glow * smooth(reach + 0.15, reach - 0.15, r)); };
  }

  /* The first frames after the map is ready can hitch */
  function whenSteady(go, fail) {
    var last = performance.now(), ends = last + 1500, calm = 0;
    requestAnimationFrame(function step(now) {
      calm = now - last < 34 ? calm + 1 : 0;
      last = now;
      try {
        if (calm > 4 || now > ends) { go(); return; }
      } catch (e) { fail(e); return; }
      requestAnimationFrame(step);
    });
  }
  function degrees(rad) { return rad * 360 / TAU; }
  /* Radians, clockwise, that the disk's x axis turns in its plane with the tilt about (ax, ay) removed */
  function planeTurn(v, tilt, ax, ay) {
    var x = v.x[0], y = -v.x[1], z = v.x[2], cs = Math.cos(-tilt), sn = Math.sin(-tilt), along = (x * ax + y * ay) * (1 - cs);
    return Math.atan2(y * cs - z * ax * sn + ay * along, x * cs + z * ay * sn + ax * along);
  }

  /* progress() takes the share loaded, 0–1 */
  window.gxWarp = function (home, phone) {
    var reach = Math.hypot(innerWidth, innerHeight) * 0.55, size = Math.ceil(reach * 2 / FULL / 2) * 2, layers = [];
    var tinted = element('gx-warp-tinted', home), sky = element('gx-warp-sky', tinted), swirl = element('gx-warp-sky', home), glare = element('gx-warp-sky', home), drops = element('gx-warp-sky', home);
    function hang(parent, pictures, span, seconds) {
      var box = element('gx-warp-clouds', parent);
      box.style.inlineSize = box.style.blockSize = reach * span + 'px';
      pictures.forEach(function (picture) { box.appendChild(picture); });
      box.animate({ rotate: ['0deg', '360deg'] }, { duration: seconds * 1000, iterations: Infinity });
      box.animate({ scale: [0.9, 1.12] }, { duration: seconds * 173, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' });
    }
    var far = clouds([warpCloud]), near = clouds([warpCloud, galaxyCloud(0.2), galaxyCloud(0.5), galaxyCloud(1.2)]);
    hang(sky, far, 0.62, 43);
    hang(swirl, near, 0.52, 31);
    hang(swirl, clouds([darkCloud]), 0.6, 37);
    /* [cloud, first opacity, change's start and end as shares loaded, easing s]; the last loading step is the longest */
    var changes = [[near[1], 0, 0.05, 0.4, 3], [near[2], 0, 0.3, 0.75, 4], [near[3], 0, 0.5, 1, 6], [near[0], 1, 0.7, 1.1, 12], [far[0], 1, 0.7, 1.1, 12]], loaded = -1;
    changes.forEach(function (c) { c[0].style.transition = 'opacity ' + c[4] + 's ease-in-out'; });
    function progress(p) {
      if (!(p > loaded)) return;
      loaded = p;
      changes.forEach(function (c) { c[0].style.opacity = Math.abs(c[1] - smooth(c[2], c[3], p)); });
    }
    progress(0);
    for (var i = 0; i < LAYERS; i++) {
      var hot = i % 3 === 2, twin = layers[i - 3];
      var stars = twin ? twin.stars : starList(Math.round(STARS * (phone ? 0.3 : 1) / LAYERS * (hot ? 0.5 : 1)), hot);
      var lines = twin ? twin.lines : streakLines(size, stars, 400 / FULL, hot ? 0 : 2);
      /* Copies, because drawing takes Firefox longest */
      var picture = twin ? copy(twin.picture) : streakPicture(size, lines);
      picture.style.inlineSize = picture.style.blockSize = size + 'px';
      (hot ? glare : sky).appendChild(picture);
      /* Lengths further apart bunch up in a long wait and leave the edges bare */
      var ms = 6000 + 30 * i, frames = [];
      for (var lap = 0; lap < LAPS; lap++) {
        var angle = i * 97 + lap * 137, end = angle + (i % 2 ? 14 : -14);
        [[0, 0], [0.14, 1], [0.82, 1], [0.9999, 0]].forEach(function (f) { frames.push({ offset: (lap + f[0]) / LAPS, opacity: f[1], scale: mix(NEAR, FAR, f[0]), rotate: mix(angle, end, f[0]) + 'deg' }); });
      }
      var anim = picture.animate(frames, { duration: ms * LAPS, iterations: Infinity, iterationStart: i / LAYERS / LAPS });
      layers.push({ stars: stars, lines: lines, hot: hot, picture: picture, anim: anim, ms: ms, first: i * 97, turn: i % 2 ? 14 : -14 });
    }

    function handover(share) {
      var css = getComputedStyle(tinted, '::after').backgroundImage, lines = [];
      /* Chromium leaves the radius in vmax */
      var radius = /([\d.]+)(px|vmax)/.exec(css);
      layers.forEach(function (l) {
        l.lines.forEach(function (s) {
          var ang = s[0] + l.at * TAU / 360, cs = Math.cos(ang) * l.from, sn = Math.sin(ang) * l.from;
          lines.push({
            inner: [s[1] * cs - s[3] * sn, s[1] * sn + s[3] * cs], outer: [s[2] * cs - s[3] * sn, s[2] * sn + s[3] * cs],
            width: s[4] * l.from, alpha: Math.min(s[5], 1) * l.light, color: s[6].match(/[\d.]+/g).map(function (v) { return v / 255; }), tinted: !l.hot, growth: l.coast / l.from,
          });
        });
      });
      return {
        lines: lines, coasting: share, unit: radius[1] * (radius[2] === 'px' ? 1 : Math.max(innerWidth, innerHeight) / 100),
        tint: Array.from(css.matchAll(/rgb\((\d+), (\d+), (\d+)\) ([\d.]+)%/g), function (m) { return [m[1] / 255, m[2] / 255, m[3] / 255, m[4] / 100]; }),
      };
    }
    var leave = null;
    function meet(done, arrival) {
      leave = function (gone) {
        if (!leave) return;
        leave = null;
        if (gone) { done(); return; }
        home.animate({ opacity: 0 }, { duration: 250, fill: 'forwards' }).finished.then(done, done);
      };
      if (arrival.over) { leave(arrival.gone); return; }
      arrival.onEnd = leave;
      whenSteady(function () {
        if (!leave) return;
        var now = document.timeline.currentTime, v = arrival.view(), ms = v.ms, N = 32, share = COAST / ms;
        /* Share of the flight by which the swirl lies on the disk; sooner if the camera ends deep inside it */
        var close = 1;
        for (var k = N; k > 0 && v.near * v.times(k / N) < 1.5 * DISK; k--) close = k / N;
        var met = clamp(close, 0.3, 0.52);
        /* (ax, ay) is the tilt's axis across the screen, with CSS's y down */
        var tilt = Math.acos(clamp(v.up[2], -1, 1)), lean = Math.hypot(v.up[0], v.up[1]) || 1, ax = v.up[1] / lean, ay = v.up[0] / lean;
        var plane = planeTurn(v, tilt, ax, ay);
        /* Up close the disk is too near or out of view, so the swirl only thins out */
        var flat = v.near > DISK * 0.25 && Math.abs(v.middle[0]) + Math.abs(v.middle[1]) < v.far * 0.25;

        var frames = [], lie = flat ? met : 1e9;
        for (k = 0; k <= N; k++) {
          var t = k / N, near = v.near * v.times(t), on = smooth(0, lie, t), move = smooth(0, lie / 2, t), deep = flat ? Math.max(near - v.middle[2], 50) : near;
          var scale = flat ? Math.exp(mix(0, Math.log(DISK / (reach * 0.26) * v.focal / deep), on)) : 1 + 8 * t;
          frames.push({
            offset: t,
            transform: 'translate(' + v.shift[0] * move + 'px,' + v.shift[1] * move + 'px) perspective(' + v.focal + 'px) translate3d(' + v.middle[0] * move + 'px,' + -v.middle[1] * move + 'px,' + (v.focal - deep) + 'px) rotate3d(' + ax + ',' + ay + ',0,' + degrees(tilt) * smooth(lie * 0.15, lie, t) + 'deg) rotate(' + degrees(plane) * on + 'deg) scale(' + scale * deep / v.focal + ')',
          });
        }
        function play(el, frames, from, to, easing) {
          el.animate(frames, { duration: (to - from) * ms, fill: 'both', easing: easing || 'linear' }).startTime = now + from * ms;
        }

        layers.forEach(function (l) {
          var laps = l.anim.effect.getComputedTiming().progress * LAPS, lap = Math.floor(laps), p = laps - lap;
          l.from = mix(NEAR, FAR, p);
          l.light = clamp(Math.min(p / 0.14, (1 - p) / 0.18), 0, 1);
          l.coast = (FAR - NEAR) * COAST / l.ms / 3;
          l.at = l.first + lap * 137 + l.turn * p;
          l.anim.cancel();
          l.picture.style.opacity = l.light;
          play(l.picture, { rotate: [l.at + 'deg', l.at + 'deg'], scale: [l.from, l.from + l.coast] }, 0, share, 'cubic-bezier(0.333, 1, 0.667, 1)');
        });
        changes.forEach(function (c) { play(c[0], { opacity: 1 - c[1] }, 0, 0.12, 'ease-out'); });
        play(tinted, { opacity: [1, 0] }, 0, share);
        play(glare, { opacity: [1, 0] }, 0, share);
        play(swirl, frames, 0, 1);
        play(swirl, { opacity: [getComputedStyle(swirl).opacity, 0] }, flat ? 0.45 : 0, flat ? LEFT : met * 0.65, 'ease-in-out');
        arrival.start(now, handover(share));
        setTimeout(function () { if (leave) { leave = null; done(); } }, ms * LEFT + 50);
      }, function (e) {
        console.warn('No landing:', e);
        if (leave) leave(true);
      });
    }

    return {
      resize: function () {
        if (leave) { leave(); return; }
        home.style.scale = Math.max(Math.hypot(innerWidth, innerHeight) * 0.55 / reach, 1);
      },
      progress: progress,
      land: function (done, arrival) {
        if (arrival) { meet(done, arrival); return; }
        layers.forEach(function (l, i) {
          var points = i < 3 ? pointPicture(size, l.stars) : copy(layers[i - 3].points);
          l.points = points;
          points.style.inlineSize = points.style.blockSize = size + 'px';
          drops.appendChild(points);
        });
        layers.forEach(function (l) {
          var laps = l.anim.effect.getComputedTiming().progress * LAPS, lap = Math.floor(laps), p = laps - lap;
          var from = mix(NEAR, FAR, p), light = clamp(Math.min(p / 0.14, (1 - p) / 0.18), 0, 1), coast = (FAR - NEAR) * LAND / l.ms / 3;
          var fly = { scale: [from, from + coast], rotate: [0, 1].map(function (k) { return l.first + lap * 137 + l.turn * (p + k * LAND / l.ms / 3) + 'deg'; }) };
          l.anim.cancel();
          [l.picture, l.points].forEach(function (el) { el.animate(fly, { duration: LAND, easing: 'cubic-bezier(0.333, 1, 0.667, 1)', fill: 'forwards' }); });
          l.picture.animate({ opacity: [light, 0] }, { duration: LAND * 0.6, fill: 'both', easing: 'ease-in-out' });
          l.points.animate({ opacity: [0, light, light, 0], offset: [0, 0.35, 0.65, 1] }, { duration: LAND, fill: 'both' });
        });
        changes.forEach(function (c) { c[0].animate({ opacity: 1 - c[1] }, { duration: LAND * 0.3, easing: 'ease-out', fill: 'forwards' }); });
        [tinted, glare].forEach(function (el) { el.animate({ opacity: [1, 0] }, { duration: LAND * 0.75, delay: LAND * 0.08, easing: 'ease-in-out', fill: 'both' }); });
        /* Mirrors the first view in camera.js: 350 up, 550 back */
        swirl.animate({ scale: ['1', '1.7 0.92'] }, { duration: LAND, easing: 'ease-in-out', fill: 'both' });
        swirl.animate([{}, { opacity: 0 }], { duration: LAND * 0.7, delay: LAND * 0.25, easing: 'ease-in-out', fill: 'both' });
        setTimeout(done, LAND);
      },
    };
  };
})();
