var XFADE = 2.0;
var MAX_VOL = 0.75;
var MIN_VOL = 0.025;
var MIN_DIST = 20;
var MAX_DIST = 900;
var SRC_PATH = 'galaxy/audio/HopefulHole.ogg';

/* Autoplay blocks are expected; the gesture retry handles them */
export function warnPlay(err) {
  if (err && err.name === 'NotAllowedError') return;
  console.warn('[galaxy audio] playback failed', err);
}

export function createAudio(camera) {
  var ctx = null;
  var masterGain = null;
  var loopTrack = null;
  var awake = false;

  function start() {
    if (!awake) return;
    if (!ctx) {
      ctx = new AudioContext();
      masterGain = ctx.createGain();
      masterGain.gain.value = 0;
      masterGain.connect(ctx.destination);
      loopTrack = createLoopTrack(ctx, SRC_PATH, masterGain);
    }
    if (ctx.state === 'suspended') ctx.resume().catch(function() {});
    loopTrack.play().catch(function(err) {
      /* A sleep cuts off a play that is still starting */
      if (!awake || err.name === 'AbortError') return;
      warnPlay(err);
      armGesture();
    });
  }

  /* Loops at zero gain cost decoding */
  function setAwake(v) {
    if (awake === v) return;
    awake = v;
    if (!v) loopTrack?.rest();
    else if (ctx || navigator.userActivation?.hasBeenActive) start();
    else armGesture();
  }

  var gestureEvents = ['click', 'keydown', 'pointerdown'];
  function armGesture() {
    gestureEvents.forEach(function(evt) {
      window.addEventListener(evt, start, { once: true });
    });
  }

  var externalGain = 1.0;

  function setGain(v) {
    externalGain = v;
    /* update() doesn't run in 2D mode */
    if (masterGain && v === 0) masterGain.gain.value = 0;
  }

  function update() {
    if (!ctx || ctx.state === 'suspended') return;
    var dist = camera.position.length();
    var t = Math.max(0, Math.min(1, (dist - MIN_DIST) / (MAX_DIST - MIN_DIST)));
    var vol = MIN_VOL + (MAX_VOL - MIN_VOL) * Math.pow(1 - t, 2);
    masterGain.gain.value = vol * externalGain;
  }

  return { update, setGain, setAwake };
}

function createLoopTrack(ctx, src, outputNode) {
  var elA = new Audio();
  var elB = new Audio();
  elA.preload = 'auto';
  elB.preload = 'auto';
  elA.src = src;
  elB.src = src;

  var srcA = ctx.createMediaElementSource(elA);
  var srcB = ctx.createMediaElementSource(elB);
  var gainA = ctx.createGain();
  var gainB = ctx.createGain();
  gainA.gain.value = 1;
  gainB.gain.value = 0;
  srcA.connect(gainA);
  srcB.connect(gainB);
  gainA.connect(outputNode);
  gainB.connect(outputNode);

  var active = 'A';
  var crossfading = false;
  var xfadeTimer = null;
  var endCrossfade = null;
  var activeEl = function() { return active === 'A' ? elA : elB; };

  function onTimeUpdate() {
    if (crossfading) return;
    var el = activeEl();
    /* A pause can leave one more of these events queued */
    if (el.paused || !el.duration || el.duration === Infinity) return;
    if (el.currentTime >= el.duration - XFADE) startCrossfade();
  }

  function startCrossfade() {
    crossfading = true;
    var now = ctx.currentTime;
    var fadingOut, fadingIn, gOut, gIn;
    if (active === 'A') {
      fadingOut = elA; fadingIn = elB; gOut = gainA; gIn = gainB;
    } else {
      fadingOut = elB; fadingIn = elA; gOut = gainB; gIn = gainA;
    }

    fadingIn.currentTime = 0;
    fadingIn.play().catch(warnPlay);

    /* Reaches about 98% in XFADE seconds */
    gOut.gain.setTargetAtTime(0, now, XFADE / 4);
    gIn.gain.setTargetAtTime(1, now, XFADE / 4);

    endCrossfade = function() {
      clearTimeout(xfadeTimer);
      xfadeTimer = endCrossfade = null;
      fadingOut.pause();
      fadingOut.currentTime = 0;
      active = active === 'A' ? 'B' : 'A';
      crossfading = false;
    };
    xfadeTimer = setTimeout(endCrossfade, XFADE * 1000 + 200);
  }

  elA.addEventListener('timeupdate', onTimeUpdate);
  elB.addEventListener('timeupdate', onTimeUpdate);

  return {
    play: function() { return activeEl().play(); },
    rest: function() {
      if (endCrossfade) endCrossfade();
      activeEl().pause();
    }
  };
}
