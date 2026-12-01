//#region src/engine/allocator.ts
var e = class {
	owner = [];
	stamp = [];
	held = /* @__PURE__ */ new Map();
	clock = 0;
	constructor(e) {
		this.reset(e);
	}
	get size() {
		return this.owner.length;
	}
	get heldCount() {
		return this.held.size;
	}
	reset(e = this.owner.length) {
		let t = Math.max(1, Math.floor(e) || 1);
		this.owner = Array(t).fill(null), this.stamp = Array(t).fill(0), this.held.clear(), this.clock = 0;
	}
	noteOn(e, t) {
		let n = ++this.clock, r = this.held.get(e);
		if (r !== void 0) return this.stamp[r] = n, {
			voice: r,
			stolen: null
		};
		let i = -1, a = 0;
		for (let e = 0; e < this.owner.length; e++) {
			if (this.owner[e] !== null) continue;
			let n = t ? t(e) : 0;
			(i < 0 || n < a || n === a && this.stamp[e] < this.stamp[i]) && (i = e, a = n);
		}
		let o = null;
		if (i < 0) {
			i = 0;
			for (let e = 1; e < this.owner.length; e++) this.stamp[e] < this.stamp[i] && (i = e);
			o = this.owner[i], o !== null && this.held.delete(o);
		}
		return this.owner[i] = e, this.stamp[i] = n, this.held.set(e, i), {
			voice: i,
			stolen: o
		};
	}
	noteOff(e) {
		let t = this.held.get(e);
		return t === void 0 ? null : (this.held.delete(e), this.owner[t] = null, this.stamp[t] = ++this.clock, t);
	}
	isFree(e) {
		return this.owner[e] === null;
	}
	voiceOf(e) {
		return this.held.get(e) ?? null;
	}
	heldNotes() {
		return [...this.held.keys()];
	}
	releaseAll() {
		let e = [...this.held.values()];
		for (let e of [...this.held.keys()]) this.noteOff(e);
		return e;
	}
};
function t() {
	let e = -1, t = -Infinity;
	return {
		next(n) {
			return Math.abs(n - t) < .04 || (e++, t = n), e;
		},
		reset() {
			e = -1, t = -Infinity;
		}
	};
}
//#endregion
//#region src/engine/glider.ts
var n = [
	"a",
	"e",
	"i",
	"o",
	"u"
], r = {
	bass: {
		a: [
			[
				600,
				0,
				60
			],
			[
				1040,
				-7,
				70
			],
			[
				2250,
				-9,
				110
			],
			[
				2450,
				-9,
				120
			]
		],
		e: [
			[
				400,
				0,
				40
			],
			[
				1620,
				-12,
				80
			],
			[
				2400,
				-9,
				100
			],
			[
				2800,
				-12,
				120
			]
		],
		i: [
			[
				250,
				0,
				60
			],
			[
				1750,
				-30,
				90
			],
			[
				2600,
				-16,
				100
			],
			[
				3050,
				-22,
				120
			]
		],
		o: [
			[
				400,
				0,
				40
			],
			[
				750,
				-11,
				80
			],
			[
				2400,
				-21,
				100
			],
			[
				2600,
				-20,
				120
			]
		],
		u: [
			[
				350,
				0,
				40
			],
			[
				600,
				-20,
				80
			],
			[
				2400,
				-32,
				100
			],
			[
				2675,
				-28,
				120
			]
		]
	},
	tenor: {
		a: [
			[
				650,
				0,
				80
			],
			[
				1080,
				-6,
				90
			],
			[
				2650,
				-7,
				120
			],
			[
				2900,
				-8,
				130
			]
		],
		e: [
			[
				400,
				0,
				70
			],
			[
				1700,
				-14,
				80
			],
			[
				2600,
				-12,
				100
			],
			[
				3200,
				-14,
				120
			]
		],
		i: [
			[
				290,
				0,
				40
			],
			[
				1870,
				-15,
				90
			],
			[
				2800,
				-18,
				100
			],
			[
				3250,
				-20,
				120
			]
		],
		o: [
			[
				400,
				0,
				70
			],
			[
				800,
				-10,
				80
			],
			[
				2600,
				-12,
				100
			],
			[
				2800,
				-12,
				130
			]
		],
		u: [
			[
				350,
				0,
				40
			],
			[
				600,
				-20,
				60
			],
			[
				2700,
				-17,
				100
			],
			[
				2900,
				-14,
				120
			]
		]
	}
}, i = {
	n: {
		kind: "nasal",
		locus: [
			250,
			1450,
			2400,
			3300
		],
		lg: [
			0,
			-16,
			-22,
			-26
		],
		trans: .07
	},
	m: {
		kind: "nasal",
		locus: [
			250,
			1100,
			2150,
			3200
		],
		lg: [
			0,
			-16,
			-22,
			-26
		],
		trans: .07
	},
	y: {
		kind: "glide",
		vowel: "i",
		trans: .06
	},
	w: {
		kind: "glide",
		vowel: "u",
		trans: .06
	},
	d: {
		kind: "stop",
		locus: [
			300,
			1700,
			2600,
			3300
		],
		burst: [
			2400,
			2.2,
			.035
		],
		vot: .012,
		trans: .03
	},
	k: {
		kind: "stop",
		locus: [
			300,
			1800,
			2400,
			3300
		],
		burst: [
			1800,
			2.4,
			.06
		],
		vot: .035,
		trans: .04
	},
	kw: {
		kind: "stop",
		vowel: "u",
		burst: [
			1700,
			2.2,
			.06
		],
		vot: .04,
		trans: .07
	},
	s: {
		kind: "fric",
		burst: [
			5e3,
			4,
			.12
		],
		vot: .07,
		trans: .04
	},
	l: {
		kind: "glide",
		locus: [
			350,
			1200,
			2500,
			3300
		],
		lg: [
			0,
			-10,
			-18,
			-24
		],
		trans: .06
	},
	r: {
		kind: "glide",
		locus: [
			400,
			1200,
			1600,
			3300
		],
		lg: [
			0,
			-8,
			-8,
			-20
		],
		trans: .06
	},
	b: {
		kind: "stop",
		locus: [
			300,
			900,
			2200,
			3e3
		],
		burst: [
			800,
			1.5,
			.03
		],
		vot: .01,
		trans: .03
	},
	p: {
		kind: "stop",
		burst: [
			900,
			1.5,
			.04
		],
		vot: .03,
		trans: .03
	},
	t: {
		kind: "stop",
		locus: [
			300,
			1800,
			2600,
			3300
		],
		burst: [
			4200,
			3,
			.04
		],
		vot: .04,
		trans: .03
	},
	g: {
		kind: "stop",
		locus: [
			300,
			1600,
			2e3,
			3e3
		],
		burst: [
			1500,
			2.4,
			.05
		],
		vot: .03,
		trans: .04
	},
	h: {
		kind: "fric",
		burst: [
			1500,
			1.2,
			.1
		],
		vot: .06,
		trans: .04
	}
}, a = {
	nah: {
		c: "n",
		a: "a",
		b: "a"
	},
	me: {
		c: "m",
		a: "e",
		b: "i"
	},
	oh: {
		c: null,
		a: "o",
		b: "u"
	},
	now: {
		c: "n",
		a: "a",
		b: "u"
	},
	queh: {
		c: "kw",
		a: "e",
		b: "e"
	},
	yah: {
		c: "y",
		a: "a",
		b: "a"
	},
	dah: {
		c: "d",
		a: "a",
		b: "o"
	},
	sah: {
		c: "s",
		a: "a",
		b: "a"
	},
	wah: {
		c: "w",
		a: "a",
		b: "a"
	},
	la: {
		c: "l",
		a: "a",
		b: "a"
	},
	lo: {
		c: "l",
		a: "o",
		b: "o"
	},
	loo: {
		c: "l",
		a: "u",
		b: "u"
	},
	lay: {
		c: "l",
		a: "e",
		b: "i"
	},
	ay: {
		c: null,
		a: "e",
		b: "i"
	},
	ah: {
		c: null,
		a: "a",
		b: "a"
	},
	ooh: {
		c: null,
		a: "u",
		b: "u"
	},
	ee: {
		c: null,
		a: "i",
		b: "i"
	},
	eh: {
		c: null,
		a: "e",
		b: "e"
	},
	ky: {
		c: "k",
		a: "i",
		b: "i"
	},
	ri: {
		c: "r",
		a: "i",
		b: "i"
	},
	dee: {
		c: "d",
		a: "i",
		b: "i"
	},
	doo: {
		c: "d",
		a: "u",
		b: "u"
	},
	bah: {
		c: "b",
		a: "a",
		b: "a"
	},
	yo: {
		c: "y",
		a: "o",
		b: "o"
	},
	meow: {
		c: "m",
		a: "i",
		b: "a"
	},
	mew: {
		c: "m",
		a: "e",
		b: "u"
	},
	mrrp: {
		c: "m",
		a: "e",
		b: "e"
	},
	woof: {
		c: "w",
		a: "o",
		b: "a"
	},
	ruff: {
		c: "r",
		a: "a",
		b: "o"
	},
	bow: {
		c: "b",
		a: "a",
		b: "u"
	},
	hoo: {
		c: "h",
		a: "u",
		b: "u"
	},
	ha: {
		c: "h",
		a: "a",
		b: "a"
	},
	hay: {
		c: "h",
		a: "e",
		b: "i"
	},
	grrk: {
		c: "g",
		a: "o",
		b: "o"
	},
	rib: {
		c: "r",
		a: "i",
		b: "i"
	},
	bit: {
		c: "b",
		a: "i",
		b: "i"
	},
	tee: {
		c: "t",
		a: "i",
		b: "i"
	},
	pip: {
		c: "p",
		a: "i",
		b: "i"
	},
	wee: {
		c: "w",
		a: "i",
		b: "i"
	},
	baa: {
		c: "b",
		a: "a",
		b: "e"
	},
	mah: {
		c: "m",
		a: "a",
		b: "a"
	},
	ow: {
		c: null,
		a: "a",
		b: "u"
	}
}, o = {
	kk: {
		label: "K.K.: nah me oh now queh",
		syllables: [
			"nah",
			"me",
			"oh",
			"now",
			"queh"
		]
	},
	babble: {
		label: "Babble: nah yah dah wah me",
		syllables: [
			"nah",
			"yah",
			"dah",
			"wah",
			"me"
		]
	},
	la: {
		label: "La: la lo loo lay",
		syllables: [
			"la",
			"lo",
			"loo",
			"lay"
		]
	},
	choir: {
		label: "Choir: ah oh ooh ay",
		syllables: [
			"ah",
			"oh",
			"ooh",
			"ay"
		]
	},
	cotillion: {
		label: "Cotillion: ah eh oh ee ooh",
		syllables: [
			"ah",
			"eh",
			"oh",
			"ee",
			"ooh"
		]
	},
	chant: {
		label: "Chant: ky ri ay lay",
		syllables: [
			"ky",
			"ri",
			"ay",
			"lay"
		]
	},
	scat: {
		label: "Scat: dee bah doo dah sah",
		syllables: [
			"dee",
			"bah",
			"doo",
			"dah",
			"sah"
		]
	},
	yodel: {
		label: "Yodel: yo lay ee ooh",
		syllables: [
			"yo",
			"lay",
			"ee",
			"ooh"
		]
	},
	whisper: {
		label: "Whisper: ha hay hoo",
		syllables: [
			"ha",
			"hay",
			"hoo"
		]
	},
	meow: {
		label: "Cat: meow mew mrrp",
		syllables: [
			"meow",
			"mew",
			"mrrp"
		]
	},
	dog: {
		label: "Dog: woof ruff bow",
		syllables: [
			"woof",
			"ruff",
			"bow"
		]
	},
	owl: {
		label: "Owl: hoo",
		syllables: ["hoo"]
	},
	frog: {
		label: "Frog: grrk rib bit",
		syllables: [
			"grrk",
			"rib",
			"bit"
		]
	},
	bird: {
		label: "Bird: tee pip wee",
		syllables: [
			"tee",
			"pip",
			"wee"
		]
	},
	whale: {
		label: "Whale: ooh ee ah ow",
		syllables: [
			"ooh",
			"ee",
			"ah",
			"ow"
		]
	},
	goat: {
		label: "Goat: baa mah",
		syllables: ["baa", "mah"]
	}
};
function s(e) {
	let t = e >>> 0;
	return () => {
		t = t + 1831565813 >>> 0;
		let e = t;
		return e = Math.imul(e ^ e >>> 15, e | 1), e ^= e + Math.imul(e ^ e >>> 7, e | 61), ((e ^ e >>> 14) >>> 0) / 4294967296;
	};
}
function c(e) {
	return e ^= e >>> 16, e = Math.imul(e, 2246822507), e ^= e >>> 13, e = Math.imul(e, 3266489909), (e ^ e >>> 16) >>> 0;
}
function l(e, t, n) {
	let r = c(Math.floor(e) ^ 2654435769), i = c(Math.floor(t) + 1663821227 | 0), a = c(Math.imul(Math.floor(n) + 1, 668265263));
	return s(c(r ^ i ^ a));
}
var u = (e) => n.includes(e);
function d(e, t, n, r) {
	let i = n(), s = n();
	if (r !== void 0 && Object.hasOwn(a, r)) return {
		syllable: a[r],
		manual: !1
	};
	if (e.mode === "vowel") return {
		syllable: {
			c: null,
			a: u(e.vowelA) ? e.vowelA : "o",
			b: u(e.vowelB) ? e.vowelB : "u"
		},
		manual: !0
	};
	let c = (Object.hasOwn(o, e.set) ? o[e.set] : o.kk).syllables, l = () => c[Math.min(c.length - 1, Math.floor(i * c.length))], d;
	return d = e.mode === "cycle" ? c[(Math.floor(t) % c.length + c.length) % c.length] : e.mode === "random" || s < e.randomness * .6 ? l() : e.mode, {
		syllable: a[d] ?? a.nah,
		manual: !1
	};
}
function f(e, t) {
	return t === "on" && e.attack !== void 0 ? e.attack : e.index;
}
var p = (e) => 10 ** (e / 20), m = (e, t, n) => e + (t - e) * n;
function h(e, t, n) {
	return r.bass[e].map((i, a) => {
		let o = r.tenor[e][a];
		return [
			m(i[0], o[0], t) * n,
			p(m(i[1], o[1], t)),
			m(i[2], o[2], t)
		];
	});
}
//#endregion
//#region src/engine/params.ts
var g = [
	"Synth",
	"AMSynth",
	"FMSynth",
	"MonoSynth",
	"DuoSynth",
	"MembraneSynth",
	"MetalSynth",
	"PluckSynth",
	"NoiseSynth",
	"FormantVoice"
];
function _(e) {
	return typeof e == "string" && g.includes(e);
}
function v(e, t, n, r, i, a) {
	return {
		kind: "number",
		path: e,
		label: t,
		group: n,
		tip: i,
		listenFor: a,
		...r
	};
}
function y(e, t, n, r, i, a, o) {
	return {
		kind: "choice",
		path: e,
		label: t,
		group: n,
		choices: r,
		default: i,
		tip: a,
		listenFor: o
	};
}
var b = [
	{
		value: "sine",
		label: "Sine"
	},
	{
		value: "triangle",
		label: "Triangle"
	},
	{
		value: "sawtooth",
		label: "Sawtooth"
	},
	{
		value: "square",
		label: "Square"
	}
], x = {
	value: "pulse",
	label: "Pulse"
}, S = [
	{
		value: "fattriangle",
		label: "Fat triangle"
	},
	{
		value: "fatsawtooth",
		label: "Fat sawtooth"
	},
	{
		value: "fatsquare",
		label: "Fat square"
	},
	{
		value: "fatpulse",
		label: "Fat pulse"
	}
], C = S.map((e) => e.value), w = ["pulse", "fatpulse"];
function T(e) {
	return typeof e == "string" && w.includes(e);
}
function E(e, t, n, r, i) {
	let a = `${e}oscillator.type`, o = [
		...b,
		...i.pulse ? [x] : [],
		...i.fat ? S : []
	], s = [y(a, `${n}Wave`, t, o, r, "The basic waveform the voice starts from, before any envelope or filter shapes it.", "Sine is pure and round, triangle is soft and hollow like an ocarina, sawtooth is bright and buzzy like brass, and square and pulse are the reedy tones of old game consoles.")];
	if (i.pulse && (s.push(v(`${e}oscillator.width`, `${n}Pulse width`, t, {
		min: 0,
		max: .9,
		default: .5,
		curve: "linear",
		step: .01,
		unit: ""
	}, "How lopsided the pulse wave is: 0 is an even square wave, 0.5 sounds like a 25% pulse, and 0.75 like a 12.5% pulse.", "Higher values thin the tone from hollow and woody toward nasal and reedy, the classic NES lead sounds.")), s[s.length - 1].visibleWhen = {
		path: a,
		equals: i.fat ? w : ["pulse"]
	}), i.fat) {
		let r = v(`${e}oscillator.spread`, `${n}Spread`, t, {
			min: 0,
			max: 100,
			default: 20,
			curve: "linear",
			step: 1,
			unit: "cents"
		}, "How far apart, in cents, the stacked copies of a fat wave are detuned from each other.", "A little spread gives a gentle chorus shimmer; a lot sounds like a detuned string section or a supersaw."), i = v(`${e}oscillator.count`, `${n}Copies`, t, {
			min: 2,
			max: 8,
			default: 3,
			curve: "linear",
			step: 1,
			unit: "voices"
		}, "How many detuned copies of the wave a fat oscillator stacks together.", "More copies make the sound thicker and smoother, at the cost of more processing per note.");
		r.visibleWhen = {
			path: a,
			equals: C
		}, i.visibleWhen = {
			path: a,
			equals: C
		}, s.push(r, i);
	}
	return s;
}
var D = {
	amp: {
		attack: ["How long a note takes to rise from silence to full volume after you press the key.", "Short values give a hard, percussive start; longer values make notes swell in like a bowed string."],
		decay: ["How long the note takes to fall from its initial peak to the sustain level.", "Short decays give a snappy pluck or blip; longer ones let the opening accent ring before it settles."],
		sustain: ["The level the note holds at while the key stays down, as a fraction of full volume.", "At 1 the note holds steady like an organ; near 0 it fades out on its own like a struck or plucked note."],
		release: ["How long the note takes to fade to silence after you let go of the key.", "Short releases cut off cleanly for staccato lines; long ones leave a tail like a sustain pedal."]
	},
	filter: {
		attack: ["How long the filter takes to open from its resting brightness up to its peak after a key is pressed.", "Short values give a bright bite at the start of each note; long ones make the tone brighten slowly, like a wah pedal rocked forward."],
		decay: ["How long the filter takes to close from its peak back down to the sustain brightness.", "Short decays make a quick, plucky bass bite; longer decays keep the brightness lingering."],
		sustain: ["How open the filter stays while the key is held, as a fraction of the full sweep.", "Low values make held notes go dark and muffled after the initial bite; high values keep them bright."],
		release: ["How long the filter takes to close after you let go of the key.", "Long releases let the tone darken gradually as the note fades instead of all at once."]
	},
	mod: {
		attack: ["How long the hidden modulating oscillator takes to fade in after a key is pressed.", "Longer values make the tone start pure and grow more complex, like a brass note blooming."],
		decay: ["How long the modulation takes to fall from its peak to its sustain amount.", "Short decays give a bright metallic strike that mellows quickly, the classic electric piano and bell attack."],
		sustain: ["How much modulation remains while the key is held, as a fraction of its peak.", "Low values leave a pure tone after the attack; high values keep held notes gritty or bell-like."],
		release: ["How long the modulation takes to fade after you let go of the key.", "Longer values let the extra color linger into the tail of the note."]
	}
};
function O(e, t, n, r, i) {
	let a = D[r], o = (e, t) => ({
		min: .001,
		max: e,
		default: t,
		curve: "log",
		unit: "s"
	}), s = [v(`${e}.attack`, `${n}Attack`, t, o(4, i.attack), ...a.attack), v(`${e}.decay`, `${n}Decay`, t, o(4, i.decay), ...a.decay)];
	if (i.sustain !== void 0 && s.push(v(`${e}.sustain`, `${n}Sustain`, t, {
		min: 0,
		max: 1,
		default: i.sustain,
		curve: "linear",
		step: .01,
		unit: ""
	}, ...a.sustain)), s.push(v(`${e}.release`, `${n}Release`, t, o(8, i.release), ...a.release)), r !== "amp" && n) for (let e of s) e.short = e.label.slice(n.length);
	return s;
}
var k = "envelope.attackCurve";
function A(e, t) {
	let n = y(k, "PUNCH UP", e, [{
		value: "linear",
		label: "Off"
	}, {
		value: "exponential",
		label: "On"
	}], t, "A snappier attack: the level leaps up at once and eases into its peak instead of climbing in a straight line.", "Clearest on attacks of 20 ms or longer, where notes bite harder up front; any filter envelope opens sooner too.");
	return n.toggle = {
		on: "exponential",
		off: "linear"
	}, n;
}
var j = {
	MonoSynth: ["envelope", "filterEnvelope"],
	DuoSynth: [
		"voice0.envelope",
		"voice0.filterEnvelope",
		"voice1.envelope",
		"voice1.filterEnvelope"
	]
};
function M(e, t, n, r) {
	let i = n.path;
	if (!n.perNote) {
		if (i !== "envelope.attackCurve") {
			Be(e, i, r);
			return;
		}
		for (let n of j[t] ?? ["envelope"]) Be(e, `${n}.attackCurve`, r);
	}
}
var N = () => v("detune", "Detune", "Pitch", {
	min: -1200,
	max: 1200,
	default: 0,
	curve: "linear",
	step: 1,
	clicks: "ladder",
	unit: "cents"
}, "Shifts the pitch of the whole voice in cents; 100 cents is one semitone and 1200 is an octave.", "Small amounts against another layer thicken the sound with a slow beating; 1200 or -1200 moves the layer a full octave."), P = () => ({
	...v("transpose", "Transpose", "Pitch", {
		min: -48,
		max: 48,
		default: 0,
		curve: "linear",
		step: 1,
		unit: "st"
	}, "Moves the whole layer up or down in semitones, up to four octaves either way; 12 is one octave.", "Stack a layer 12, 19, or 24 semitones up for the bright overtones of bells, glockenspiels, and organ stops."),
	perNote: !0
}), F = () => v("portamento", "Glide", "Pitch", {
	min: 0,
	max: 1,
	default: 0,
	curve: "linear",
	step: .005,
	unit: "s"
}, "How long the pitch slides from one note to the next. It only applies when a voice moves to a new note, so it is clearest with Voices set to 1.", "At 0 notes jump cleanly; small values add a vocal slur between notes, and longer ones give the swoop of a slide guitar or a 303 bass line."), I = 16;
function L(e) {
	let t = [v("harmonicity", "Mod ratio", "Modulation", {
		min: .25,
		max: e ? I : 8,
		default: 3,
		curve: "log",
		unit: "×"
	}, "The pitch ratio between the hidden modulating oscillator and the one you hear; 2 puts the modulator an octave above.", e ? "Whole numbers like 1, 2, and 3 give clean, musical tones; in-between values like 1.41 or 3.5 sound clangorous and bell-like." : "Whole numbers add clean, organ-like overtones; uneven values add a ring-modulated, robotic shimmer.")];
	return e && t.push(v("modulationIndex", "Mod depth", "Modulation", {
		min: .1,
		max: 100,
		default: 10,
		curve: "log",
		unit: ""
	}, "How strongly the modulating oscillator bends the pitch of the one you hear, which sets how many overtones are added.", "Low values are soft and flute-like; high values turn bright and brassy, then harsh and metallic.")), t.push(y("modulation.type", "Mod wave", "Modulation", b, "square", "The waveform of the hidden modulating oscillator.", "Sine modulation is smooth and bell-like; square and sawtooth add buzzier, grittier overtones."), ...O("modulationEnvelope", "Modulation envelope", "Mod ", "mod", {
		attack: .5,
		decay: .01,
		sustain: 1,
		release: .5
	})), t;
}
function R() {
	return [
		...E("", "Oscillator", "", "triangle", {
			pulse: !0,
			fat: !0
		}),
		...O("envelope", "Envelope", "", "amp", {
			attack: .005,
			decay: .1,
			sustain: .3,
			release: 1
		}),
		A("Envelope", "linear"),
		P(),
		N(),
		F()
	];
}
function z(e) {
	return [
		...E("", "Oscillator", "", "sine", {
			pulse: !0,
			fat: !0
		}),
		...O("envelope", "Envelope", "", "amp", {
			attack: .01,
			decay: .01,
			sustain: 1,
			release: .5
		}),
		A("Envelope", "linear"),
		...L(e),
		P(),
		N(),
		F()
	];
}
function ee(e) {
	return [{
		...v("keyTrack", "Key tracking", e, {
			min: 0,
			max: 1,
			default: 0,
			curve: "linear",
			step: .01,
			unit: ""
		}, "How far the cutoff follows the note you play: at 1 it moves an octave for every octave, measured from middle C.", "Keeps guitars, harpsichords, and brass equally bright from the bottom of the keyboard to the top; at 0 high notes sound duller than low ones."),
		perNote: !0
	}, {
		...v("velocityToFilter", "Velocity to filter", e, {
			min: 0,
			max: 1,
			default: 0,
			curve: "linear",
			step: .01,
			unit: ""
		}, "How much playing harder opens the filter envelope further; at 1 the softest notes get no sweep at all.", "The 303 accent, a guitar pick dug in, or brass that brightens when pushed; at 0 every note opens the same way."),
		perNote: !0
	}];
}
var B = "The resting cutoff frequency of the filter, the brightness the note settles back to when the filter envelope closes.", te = "Lower values make the voice darker and more muffled; higher values let more buzz and sparkle through.";
function ne() {
	return [
		...E("", "Oscillator", "", "sawtooth", {
			pulse: !0,
			fat: !0
		}),
		y("filter.type", "Filter type", "Filter", [
			{
				value: "lowpass",
				label: "Low-pass"
			},
			{
				value: "highpass",
				label: "High-pass"
			},
			{
				value: "bandpass",
				label: "Band-pass"
			}
		], "lowpass", "Which part of the sound the filter keeps: low-pass keeps the lows, high-pass the highs, and band-pass a band in the middle.", "Low-pass is the classic warm synth bass; high-pass thins a sound out; band-pass sounds nasal, like a telephone."),
		v("filterEnvelope.baseFrequency", "Cutoff", "Filter", {
			min: 20,
			max: 2e4,
			default: 200,
			curve: "log",
			unit: "Hz"
		}, B, te),
		v("filter.Q", "Resonance", "Filter", {
			min: .1,
			max: 20,
			default: 1,
			curve: "log",
			unit: ""
		}, "How much the filter emphasizes the frequencies right at its cutoff point.", "Higher values add a whistling, vocal peak that sings as the filter sweeps; very high values squeal."),
		v("filterEnvelope.octaves", "Envelope amount", "Filter", {
			min: 0,
			max: 8,
			default: 3,
			curve: "linear",
			step: .1,
			unit: "oct"
		}, "How far, in octaves, the filter envelope opens the cutoff above its resting frequency.", "At 0 the tone stays static; 2–4 octaves give the classic sweep at the start of each note."),
		...ee("Filter"),
		...O("filterEnvelope", "Filter envelope", "Filter ", "filter", {
			attack: .6,
			decay: .2,
			sustain: .5,
			release: 2
		}),
		...O("envelope", "Envelope", "", "amp", {
			attack: .005,
			decay: .1,
			sustain: .9,
			release: 1
		}),
		A("Envelope", "linear"),
		P(),
		N(),
		F()
	];
}
function re(e) {
	let t = `voice${e}.`, n = `Voice ${e + 1}`, r = `V${e + 1} `;
	return [
		...E(t, n, r, "sawtooth", {
			pulse: !0,
			fat: !1
		}),
		v(`${t}filterEnvelope.baseFrequency`, `${r}Cutoff`, n, {
			min: 20,
			max: 2e4,
			default: 200,
			curve: "log",
			unit: "Hz"
		}, B, te),
		...O(`${t}envelope`, n, r, "amp", {
			attack: .01,
			decay: .01,
			sustain: 1,
			release: .5
		})
	];
}
function ie() {
	return [
		v("harmonicity", "2nd ratio", "Voices", {
			min: .25,
			max: 8,
			default: 1.5,
			curve: "log",
			unit: "×"
		}, "How far the second voice sits above the first, as a multiple of its pitch: 1.5 is a fifth above.", "At 1 the voices double in unison, 2 adds an octave, and 1.5 gives a hollow power-chord fifth."),
		A("Voices", "linear"),
		v("vibratoAmount", "Vibrato depth", "Vibrato", {
			min: 0,
			max: 1,
			default: .5,
			curve: "linear",
			step: .01,
			unit: ""
		}, "How deep the built-in pitch wobble is.", "Small amounts add a gentle, singer-like waver; large amounts sound seasick."),
		v("vibratoRate", "Vibrato rate", "Vibrato", {
			min: .1,
			max: 20,
			default: 5,
			curve: "log",
			unit: "Hz"
		}, "How fast the built-in pitch wobble cycles, in wobbles per second.", "Around 5–6 Hz feels like a singer or violinist; slower rates drift and faster ones flutter."),
		...re(0),
		...re(1),
		...ee("Filter"),
		P(),
		N(),
		F()
	];
}
var ae = "oscillator.restart";
function oe() {
	let e = y(ae, "RESTART", "Oscillator", [{
		value: "off",
		label: "Off"
	}, {
		value: "on",
		label: "On"
	}], "off", "Starts the square wave over on every new hit, so repeated hits match. The Tone engine always does this; the switch makes the Elementary engine do it too.", "Clearest on very short hits, where the wave only gets a few cycles: each hit keeps the same click instead of varying a little.");
	return e.toggle = {
		on: "on",
		off: "off"
	}, e.perNote = !0, e.optional = !0, e.visibleWhen = {
		path: "oscillator.type",
		equals: ["square"]
	}, e;
}
function se() {
	return [
		...E("", "Oscillator", "", "sine", {
			pulse: !1,
			fat: !1
		}),
		oe(),
		v("pitchDecay", "Pitch drop", "Pitch", {
			min: .001,
			max: .5,
			default: .05,
			curve: "log",
			unit: "s"
		}, "How long the pitch takes to fall from its high starting point down to the played note.", "Very short values give a tight, clicky kick; longer ones give the falling boom of a tom or a zappy laser."),
		v("octaves", "Drop range", "Pitch", {
			min: 1,
			max: 16,
			default: 10,
			curve: "linear",
			step: .1,
			unit: "×"
		}, "How many times higher than the played note the pitch starts before it drops: 2× is one octave up, 8× is three.", "Small values give a soft, round thump; large values add a sharp, punchy click to the front of each hit."),
		...O("envelope", "Envelope", "", "amp", {
			attack: .001,
			decay: .4,
			sustain: .01,
			release: 1.4
		}),
		A("Envelope", "exponential"),
		P(),
		N(),
		{
			...F(),
			tip: "How long a still-sounding skin slides to the next pitch. It only slides while the skin rings, so it is clearest with Voices set to 1; a same-pitch stroke always strikes fresh.",
			listenFor: "At 0 every note strikes with its pitch drop; above 0 a sounding skin slides to the next pitch with no fresh drop, like a hand pressing a frame drum's skin."
		}
	];
}
var ce = "partials", le = 1.8;
function ue(e) {
	return e[ce] === "tr808" ? le : null;
}
function de() {
	let e = y(ce, "TR-808 TUNING", "Tone", [{
		value: "classic",
		label: "Off"
	}, {
		value: "tr808",
		label: "On"
	}], "classic", "Moves the third of the six stacked oscillators to where the Roland TR-808's sits: 369.6 Hz against the lowest at 205.3, in place of 396.6.", "Clearest on a cymbal or open hat with a low Brightness: the clang shifts color, while the pitch stays where it was.");
	return e.toggle = {
		on: "tr808",
		off: "classic"
	}, e.perNote = !0, e.rebuild = !0, e.optional = !0, e;
}
function fe() {
	return [
		v("harmonicity", "Pitch ratio", "Tone", {
			min: .5,
			max: 20,
			default: 5.1,
			curve: "log",
			unit: "×"
		}, "The ratio between the pitches of the stacked oscillators that build the metallic tone.", "Changing it moves the hit between cymbal, cowbell, and gong colors; 5.1 is a classic hi-hat."),
		v("modulationIndex", "Density", "Tone", {
			min: 1,
			max: 100,
			default: 32,
			curve: "log",
			unit: ""
		}, "How much the stacked oscillators bend each other, which sets how dense the overtones are.", "Low values sound like a tuned bell or cowbell; high values dissolve into a dense, hissy cymbal wash."),
		v("resonance", "Brightness", "Tone", {
			min: 200,
			max: 7e3,
			default: 4e3,
			curve: "log",
			unit: "Hz"
		}, "The lowest frequency the built-in high-pass filter lets through, which sets the floor of the hit.", "Low values add body and clang; high values leave only the thin sizzle at the top of a hi-hat."),
		v("octaves", "Filter sweep", "Tone", {
			min: 0,
			max: 4,
			default: 1.5,
			curve: "linear",
			step: .1,
			unit: "oct"
		}, "How far, in octaves, the filter opens above the brightness setting during each hit.", "Higher values make each hit sweep brighter and splashier; with brightness already high, a big sweep thins the hit to almost nothing."),
		de(),
		...O("envelope", "Envelope", "", "amp", {
			attack: .001,
			decay: 1.4,
			sustain: 0,
			release: .2
		}),
		A("Envelope", "linear"),
		P(),
		N()
	];
}
function pe() {
	let e = v("resonance", "Sustain", "String", {
		min: .1,
		max: .99,
		default: .7,
		curve: "linear",
		step: .01,
		unit: ""
	}, "How much energy the virtual string keeps on each pass, which sets how long the note rings.", "Low values give a short, dead thunk like pizzicato; values near the top ring out like a harp.");
	e.rebuild = !0, e.visibleWhen = {
		path: "stringDecay",
		equals: ["sustain"]
	};
	let t = v("ringTime", "Ring time", "String", {
		min: .05,
		max: 20,
		default: 1.5,
		curve: "log",
		unit: "s"
	}, "How long a plucked note takes to die away to silence, the same for every note from low to high.", "Short times give a muted, plucky thunk; long ones let a harp or a steel string ring on.");
	t.visibleWhen = {
		path: "stringDecay",
		equals: ["ring"]
	}, t.perNote = !0;
	let n = y("stringDecay", "String decay", "String", [{
		value: "sustain",
		label: "Sustain (fixed loop)"
	}, {
		value: "ring",
		label: "Ring time"
	}], "sustain", "How the string's ring is set: Sustain keeps the same loop strength on every note, so high notes die faster; Ring time sets one length in seconds for all of them.", "Sustain lets high notes fade sooner, as they do on a real string; Ring time lets them sing as long as low ones.");
	n.perNote = !0;
	let r = y("tuning", "IN TUNE", "Pitch", [{
		value: "classic",
		label: "Off"
	}, {
		value: "exact",
		label: "On"
	}], "classic", "Tunes the virtual string to the nearest pitch it can reach. Off, it always runs a little flat, more on higher notes.", "Clearest against other layers or instruments: high plucks stop sounding sour beside them.");
	r.toggle = {
		on: "exact",
		off: "classic"
	}, r.perNote = !0;
	let i = v("velocity", "Velocity", "String", {
		min: 0,
		max: 1,
		default: 0,
		curve: "linear",
		step: .01,
		unit: ""
	}, "How much harder playing makes the pluck louder; at 0 every note plays at full level.", "Raise it for fingerpicked parts with soft and loud notes; leave it at 0 for an even, machine-like strum.");
	i.perNote = !0;
	let a = {
		...N(),
		perNote: !0
	}, o = P();
	return [
		v("attackNoise", "Pick noise", "String", {
			min: .1,
			max: 20,
			default: 1,
			curve: "log",
			unit: "cycles"
		}, "How long the burst of noise that sets the virtual string moving lasts, measured in cycles of the played note.", "Low values give a soft, rounded fingertip pluck; high values add a scratchy pick attack, like a harpsichord quill."),
		v("dampening", "Damping", "String", {
			min: 200,
			max: 7e3,
			default: 4e3,
			curve: "log",
			unit: "Hz"
		}, "The cutoff of the filter inside the virtual string, which sets how quickly its high overtones die away.", "Low values sound like a muted or nylon-string pluck; high values ring like bright steel strings."),
		n,
		e,
		t,
		v("release", "Release", "String", {
			min: .01,
			max: 4,
			default: 1,
			curve: "log",
			unit: "s"
		}, "How long the string takes to stop ringing after you let go of the key.", "Short values mute the string like a palm resting on it; long ones let it ring naturally."),
		i,
		r,
		o,
		a
	];
}
var me = "filter.type", V = "filter.frequency", he = "filter.Q", ge = [
	"lowpass",
	"bandpass",
	"highpass"
], _e = 1200, ve = 1;
function ye() {
	let e = y(me, "Noise filter", "Filter", [
		{
			value: "off",
			label: "Off"
		},
		{
			value: "lowpass",
			label: "Low-pass"
		},
		{
			value: "bandpass",
			label: "Band-pass"
		},
		{
			value: "highpass",
			label: "High-pass"
		}
	], "off", "Shapes this layer's noise after its envelope: low-pass keeps the lows, band-pass a band around the cutoff, and high-pass the highs. Each noise voice runs its own filter, which costs a little on a phone.", "High-pass lifts snare wires clear of the drum body, band-pass gives a clap its boxy snap, and low-pass dulls a hiss into a thud."), t = v(V, "Cutoff", "Filter", {
		min: 20,
		max: 2e4,
		default: _e,
		curve: "log",
		unit: "Hz"
	}, "Where the filter starts to act on the noise.", "The noise thins as a high-pass rises and darkens as a low-pass falls; a band-pass moves its whole color up or down."), n = v(he, "Resonance", "Filter", {
		min: .1,
		max: 20,
		default: ve,
		curve: "log",
		unit: ""
	}, "How much the filter emphasizes the frequencies right at the cutoff: in decibels on low-pass and high-pass, and as a plain ratio on band-pass, where higher also narrows the band.", "Higher values give the noise a pitch of its own, from a boxy honk to a whistle.");
	for (let r of [
		e,
		t,
		n
	]) r.perNote = !0, r.rebuild = !0, r.optional = !0;
	for (let e of [t, n]) e.visibleWhen = {
		path: me,
		equals: ge
	};
	return [
		e,
		t,
		n
	];
}
function H(e) {
	let t = ge.find((t) => t === e[me]);
	if (!t) return null;
	let n = (t, n) => {
		let r = e[t];
		return typeof r == "number" && Number.isFinite(r) ? r : n;
	};
	return {
		type: t,
		frequency: n(V, _e),
		Q: n(he, ve)
	};
}
function be() {
	return [
		y("noise.type", "Noise color", "Noise", [
			{
				value: "white",
				label: "White"
			},
			{
				value: "pink",
				label: "Pink"
			},
			{
				value: "brown",
				label: "Brown"
			}
		], "white", "The color of the noise: white is even across all frequencies, pink tilts darker, and brown is darkest.", "White hisses like a hi-hat or snare wires, pink sounds like rain or surf, and brown rumbles like wind or distant thunder."),
		...O("envelope", "Envelope", "", "amp", {
			attack: .005,
			decay: .1,
			sustain: 0,
			release: .3
		}),
		A("Envelope", "linear"),
		...ye()
	];
}
var xe = [
	{
		value: "a",
		label: "ah (father)"
	},
	{
		value: "e",
		label: "eh (say)"
	},
	{
		value: "i",
		label: "ee (see)"
	},
	{
		value: "o",
		label: "oh (go)"
	},
	{
		value: "u",
		label: "oo (moon)"
	}
];
function Se() {
	let e = y("vowelA", "Vowel", "Syllable", xe, "o", "The vowel each note sings in plain vowel mode, and where its glide starts.", "Ah and oh sound open and warm, ee and oo sound closed and small; eh sits in between."), t = y("vowelB", "Glide-to vowel", "Syllable", xe, "u", "The vowel a held note drifts toward in plain vowel mode.", "Oh gliding to oo gives a rounded \"ohw\"; ah gliding to ee gives a bright \"eye\".");
	e.visibleWhen = {
		path: "syllableMode",
		equals: ["vowel"]
	}, t.visibleWhen = {
		path: "syllableMode",
		equals: ["vowel"]
	};
	let n = y("chordSyllables", "Chords share a syllable", "Syllable", [{
		value: "off",
		label: "Off"
	}, {
		value: "on",
		label: "On"
	}], "off", "Every note of a chord sings the same syllable, and the set moves on once per chord instead of once per note.", "Clearest on block chords: on, the whole chord sings one vowel together like a choir; off, its notes scatter across the set.");
	n.toggle = {
		on: "on",
		off: "off"
	}, n.visibleWhen = {
		path: "syllableMode",
		equals: ["cycle"]
	};
	let r = Object.entries(o).map(([e, t]) => ({
		value: e,
		label: t.label
	}));
	return [
		y("syllableMode", "Syllables", "Syllable", [
			{
				value: "cycle",
				label: "Cycle the set"
			},
			{
				value: "random",
				label: "Random from the set"
			},
			{
				value: "vowel",
				label: "Plain vowel"
			},
			...Object.keys(a).map((e) => ({
				value: e,
				label: `Always "${e}"`
			}))
		], "cycle", "Which bit of gibberish each note sings: the set in order, a seeded pick from the set, a plain vowel, or one fixed syllable.", "Cycle gives the steady nah-me-oh-now-queh patter; Random sounds more like real chatter, and a fixed syllable is the most robotic."),
		y("syllableSet", "Syllable set", "Syllable", r, "kk", "The pool of sounds that Cycle and Random draw from, so a cat can meow and a choir can sing \"ah\".", "Each set changes the consonants and vowels at once; try Babble for villager chatter or Choir for soft open vowels."),
		n,
		v("seed", "Lyric seed", "Syllable", {
			min: 1,
			max: 999,
			default: 7,
			curve: "linear",
			step: 1,
			clicks: 1,
			unit: ""
		}, "Picks the made-up lyrics Random mode and Randomness choose. The same seed sings the same words on the same notes every time.", "Step through seeds on a phrase until the gibberish lands; the game sings it the same way. Live notes follow the order you play them."),
		e,
		t,
		v("morph", "Vowel glide", "Syllable", {
			min: 0,
			max: 1,
			default: .6,
			curve: "linear",
			step: .01,
			unit: ""
		}, "How far each held note slides from its first vowel toward its second, the slur that turns \"nah\" into \"now\".", "At 0 every vowel holds still and sounds sung; near 1 notes bend into diphthongs that sound more like words."),
		v("morphTime", "Glide time", "Syllable", {
			min: .05,
			max: 1.5,
			default: .35,
			curve: "log",
			unit: "s"
		}, "How long that vowel slide takes once the note has landed.", "Short glides sound chatty and quick; long ones give a lazy, drawn-out croon."),
		v("consonant", "Consonants", "Syllable", {
			min: 0,
			max: 1,
			default: .7,
			curve: "linear",
			step: .01,
			unit: ""
		}, "How strongly the n, m, k, s, and other sounds at the start of each syllable come through.", "Low values blur the syllables into humming vowels; high values make every note pop like a spoken word."),
		v("randomness", "Randomness", "Syllable", {
			min: 0,
			max: 1,
			default: .35,
			curve: "linear",
			step: .01,
			unit: ""
		}, "How much each note wanders: a fixed syllable sometimes swaps, and pitch and vowel color shift a little per note.", "A touch keeps a phrase from sounding like a machine; a lot sounds tipsy and off-key."),
		v("voiceMix", "Bass to tenor", "Voice", {
			min: 0,
			max: 1,
			default: .35,
			curve: "linear",
			step: .01,
			unit: ""
		}, "Blends between a bass singer's vowel shapes and a tenor's.", "Toward bass the vowels turn low and woolly; toward tenor they get lighter and clearer."),
		v("formantShift", "Voice size", "Voice", {
			min: .7,
			max: 1.5,
			default: 1,
			curve: "log",
			step: .01,
			unit: "×"
		}, "Scales the size of the throat the voice comes from without changing the note: under 1 is a bigger body, over 1 a smaller one.", "Push it up for chipmunk Animalese and tiny villagers; pull it down for giants, frogs, and whales."),
		v("bandwidth", "Vowel sharpness", "Voice", {
			min: .5,
			max: 3,
			default: 1.2,
			curve: "log",
			unit: "×"
		}, "How wide each vowel resonance is: low values are narrow and focused, high values broad and blurred.", "Low settings sound crisp and robotic; high ones sound soft and mumbly, as if singing through a smile."),
		y("source", "Source wave", "Voice", [{
			value: "glottal",
			label: "Glottal (soft)"
		}, {
			value: "saw",
			label: "Sawtooth (buzzy)"
		}], "glottal", "The raw buzz the vowels are carved from, before any shaping.", "Glottal is round and gentle like a real throat; sawtooth is buzzier and cuts through a busy mix."),
		v("brightness", "Brightness", "Voice", {
			min: 600,
			max: 9e3,
			default: 3200,
			curve: "log",
			unit: "Hz"
		}, "A low-pass on the raw buzz that opens or darkens it before the vowels shape it.", "Low values sound hooded and far away, like an owl; high values add a forward, nasal edge."),
		v("breath", "Breathiness", "Voice", {
			min: 0,
			max: 1,
			default: .18,
			curve: "linear",
			step: .01,
			unit: ""
		}, "How much airy hiss is mixed in through the vowels, with the buzz backing off as it rises.", "A little makes the voice intimate; near 1 it turns into a whisper with only a ghost of pitch."),
		v("roughness", "Roughness", "Voice", {
			min: 0,
			max: 1,
			default: 0,
			curve: "linear",
			step: .01,
			unit: ""
		}, "Chops the voice in fast pulses, the way a creaky or growling throat does.", "Low values give a sleepy vocal fry; high values become a growl, a bark, or a frog's croak. At 0 it costs nothing."),
		P(),
		N(),
		v("portamento", "Glide", "Pitch", {
			min: 0,
			max: .4,
			default: .06,
			curve: "linear",
			step: .005,
			unit: "s"
		}, "How long the pitch slides from the previous note when Scoop is off; it also sets how fast a scoop swoops.", "Small values add a vocal slur between notes; longer ones sound like a lazy, sliding crooner."),
		v("scoop", "Scoop", "Pitch", {
			min: 0,
			max: 300,
			default: 40,
			curve: "linear",
			step: 1,
			clicks: "ladder",
			unit: "cents"
		}, "Starts every note this far flat and swoops up to pitch; 100 cents is one semitone.", "A little is the crooner's signature; a lot sounds like a meow, a yodel flip, or a whale."),
		v("pitchDrop", "Fall on release", "Pitch", {
			min: 0,
			max: 1200,
			default: 0,
			curve: "linear",
			step: 1,
			clicks: "ladder",
			unit: "cents"
		}, "How far the pitch sags while a note fades out after you let go.", "Pair it with a longer release to hear it: a few hundred cents gives a meow's droop or the end of a bark."),
		v("vibDepth", "Vibrato depth", "Vibrato", {
			min: 0,
			max: 100,
			default: 28,
			curve: "linear",
			step: 1,
			unit: "cents"
		}, "How wide the singer's pitch wobble is, in cents.", "Around 20–40 sounds like a natural singer; wider sounds operatic, then shaky like a goat."),
		v("vibRate", "Vibrato rate", "Vibrato", {
			min: 2,
			max: 9,
			default: 5.2,
			curve: "linear",
			step: .1,
			unit: "Hz"
		}, "How many times per second the pitch wobbles.", "About 5–6 sounds like a singer; slower drifts dreamily, faster flutters like a bird."),
		v("vibDelay", "Vibrato delay", "Vibrato", {
			min: 0,
			max: 1.2,
			default: .3,
			curve: "linear",
			step: .01,
			unit: "s"
		}, "How long a held note stays straight before the wobble fades in.", "Short notes stay clean while long ones bloom, the way trained singers do; at 0 every note wobbles at once."),
		v("envelope.attack", "Attack", "Envelope", {
			min: .002,
			max: 2,
			default: .03,
			curve: "log",
			unit: "s"
		}, "How long the voice takes to swell in on each syllable: after the burst of a k, t, or s, and through the hum of an n or m.", "Short attacks spit syllables out like chatter; long ones make a soft, swelling choir."),
		v("envelope.release", "Release", "Envelope", {
			min: .01,
			max: 4,
			default: .25,
			curve: "log",
			unit: "s"
		}, "How long the voice takes to fade after you let go, and how long any fall on release lasts.", "Short releases clip words off neatly; long ones let each note sigh away.")
	];
}
var U = {
	Synth: R(),
	AMSynth: z(!1),
	FMSynth: z(!0),
	MonoSynth: ne(),
	DuoSynth: ie(),
	MembraneSynth: se(),
	MetalSynth: fe(),
	PluckSynth: pe(),
	NoiseSynth: be(),
	FormantVoice: Se()
}, Ce = "cutoffScale.factor", we = {
	Synth: {
		detune: "detune",
		"oscillator.width": "oscillator.width"
	},
	AMSynth: {
		detune: "detune",
		"oscillator.width": "oscillator.width",
		harmonicity: "harmonicity.factor"
	},
	FMSynth: {
		detune: "detune",
		"oscillator.width": "oscillator.width",
		harmonicity: "harmonicity.factor",
		modulationIndex: "modulationIndex.factor"
	},
	MonoSynth: {
		detune: "detune",
		"oscillator.width": "oscillator.width",
		"filterEnvelope.baseFrequency": Ce,
		"filter.Q": "filter.Q"
	},
	DuoSynth: {
		detune: "detune",
		harmonicity: "harmonicity.factor",
		vibratoAmount: "vibratoAmount",
		vibratoRate: "vibratoRate",
		"voice0.oscillator.width": "voice0.oscillator.width",
		"voice1.oscillator.width": "voice1.oscillator.width"
	},
	MembraneSynth: { detune: "detune" },
	MetalSynth: { detune: "detune" },
	PluckSynth: {},
	NoiseSynth: {},
	FormantVoice: {
		detune: "osc.detune",
		brightness: "tilt.frequency",
		breath: "breathSig",
		formantShift: "shiftSig",
		vibRate: "vibLfo.frequency"
	}
};
for (let e of g) for (let t of U[e]) Object.hasOwn(we[e], t.path) && (t.modulatable = !0);
function Te(e, t) {
	return Object.hasOwn(we[e], t) ? we[e][t] : void 0;
}
function Ee(e, t) {
	return Te(e, t) === Ce;
}
var De = {
	Synth: [""],
	AMSynth: [""],
	FMSynth: [""],
	MonoSynth: [""],
	DuoSynth: ["voice0.", "voice1."]
};
function Oe(e, t, n) {
	return (De[e] ?? []).filter((e) => T(t[`${e}oscillator.type`]) && n(`${e}oscillator.width`));
}
var ke = 10;
function Ae(e) {
	return Math.exp(-2 * Math.PI * ke / e);
}
function je(e, t) {
	let { min: n, max: r } = e;
	if (!(r > n)) return 0;
	let i = Math.min(r, Math.max(n, t)), a = e.curve === "log" && n > 0 ? Math.log(i / n) / Math.log(r / n) : (i - n) / (r - n);
	return Number.isFinite(a) ? a : 0;
}
function Me(e, t) {
	let { min: n, max: r } = e, i = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
	return e.curve === "log" && n > 0 ? n * (r / n) ** i : n + (r - n) * i;
}
function Ne(e, t) {
	return U[e].find((e) => e.path === t);
}
function Pe(e) {
	let t = {};
	for (let n of U[e]) n.optional || (t[n.path] = n.default);
	return t;
}
function Fe(e, t) {
	if (e.kind === "choice") return typeof t == "string" && e.choices.some((e) => e.value === t) ? t : void 0;
	if (typeof t != "number" || !Number.isFinite(t)) return;
	let n = Math.min(e.max, Math.max(e.min, t));
	return e.step === 1 && (n = Math.round(n)), n;
}
function Ie(e, t) {
	return Le(U[e], t);
}
function Le(e, t) {
	let n = typeof t == "object" && t ? t : {}, r = {};
	for (let t of e) {
		let e = (Object.prototype.hasOwnProperty.call(n, t.path) ? Fe(t, n[t.path]) : void 0) ?? t.default;
		(!t.optional || e !== t.default) && (r[t.path] = e);
	}
	return r;
}
function Re(e, t, n) {
	let r = e.visibleWhen;
	if (!r) return !0;
	let i = t[r.path] ?? Ne(n, r.path)?.default;
	return typeof i == "string" && r.equals.includes(i);
}
var ze = /* @__PURE__ */ new Set([
	"__proto__",
	"prototype",
	"constructor"
]);
function Be(e, t, n) {
	let r = t.split(".");
	if (r.some((e) => e === "" || ze.has(e))) throw Error(`Invalid param path "${t}"`);
	let i = e;
	for (let e = 0; e < r.length - 1; e++) {
		let t = i[r[e]];
		(typeof t != "object" || !t) && (i[r[e]] = {}), i = i[r[e]];
	}
	i[r[r.length - 1]] = n;
}
function Ve(e, t) {
	let n = {};
	for (let r of U[e]) Re(r, t, e) && M(n, e, r, t[r.path] ?? r.default);
	return n;
}
function He(e, t, n) {
	let r = {};
	for (let i of U[e]) i.path !== n && i.visibleWhen?.path !== n || !Re(i, t, e) || M(r, e, i, t[i.path] ?? i.default);
	return r;
}
var Ue = [
	"filter",
	"distortion",
	"bitcrusher",
	"chorus",
	"phaser",
	"tremolo",
	"eq",
	"compressor",
	"delay",
	"reverb"
];
function We(e) {
	return typeof e == "string" && Ue.includes(e);
}
var W = [
	{
		value: "4m",
		label: "4 bars",
		quarters: 16
	},
	{
		value: "2m",
		label: "2 bars",
		quarters: 8
	},
	{
		value: "1m",
		label: "1 bar",
		quarters: 4
	},
	{
		value: "2n",
		label: "1/2",
		quarters: 2
	},
	{
		value: "2n.",
		label: "1/2 dotted",
		quarters: 3
	},
	{
		value: "2t",
		label: "1/2 triplet",
		quarters: 4 / 3
	},
	{
		value: "4n",
		label: "1/4",
		quarters: 1
	},
	{
		value: "4n.",
		label: "1/4 dotted",
		quarters: 1.5
	},
	{
		value: "4t",
		label: "1/4 triplet",
		quarters: 2 / 3
	},
	{
		value: "8n",
		label: "1/8",
		quarters: .5
	},
	{
		value: "8n.",
		label: "1/8 dotted",
		quarters: .75
	},
	{
		value: "8t",
		label: "1/8 triplet",
		quarters: 1 / 3
	},
	{
		value: "16n",
		label: "1/16",
		quarters: .25
	},
	{
		value: "16t",
		label: "1/16 triplet",
		quarters: 1 / 6
	},
	{
		value: "32n",
		label: "1/32",
		quarters: .125
	}
], Ge = W.map(({ value: e, label: t }) => ({
	value: e,
	label: t
})), Ke = "1m";
function qe(e) {
	return W.find((t) => t.value === e)?.quarters ?? null;
}
function Je(e, t) {
	let n = qe(e) ?? 1;
	return 60 / (Number.isFinite(t) && t > 0 ? t : 120) * n;
}
var Ye = () => {
	let e = v("wet", "Mix", "Mix", {
		min: 0,
		max: 1,
		default: 1,
		curve: "linear",
		step: .01,
		unit: "%"
	}, "How much of the effected sound is heard against the dry sound going in.", "At 100% you hear only the pedal; lower values blend the untouched sound back in.");
	return e.modulatable = !0, e;
}, Xe = (e) => (e.modulatable = !0, e), Ze = (e) => (e.rebuild = !0, e), Qe = [{
	value: "off",
	label: "Off"
}, {
	value: "on",
	label: "On"
}];
function $e(e, t, n, r, i, a) {
	let o = y(e, t, n, Qe, r, i, a);
	return o.toggle = {
		on: "on",
		off: "off"
	}, o;
}
function et(e, t, n, r, i, a = {}) {
	let o = $e("sync", "Sync", e, a.synced ? "on" : "off", t, n), s = y("division", a.label ?? "Rate", e, a.choices ?? Ge, a.division ?? Ke, r, i);
	if (a.optional !== !1) for (let e of [o, s]) e.optional = !0;
	return [o, s];
}
var tt = (e) => (e.optional = !0, e), nt = (e, t, n) => (e.visibleWhen = {
	path: t,
	equals: n
}, e), rt = [
	{
		value: "sine",
		label: "Sine"
	},
	{
		value: "triangle",
		label: "Triangle"
	},
	{
		value: "square",
		label: "Square"
	},
	{
		value: "sawtooth",
		label: "Sawtooth"
	}
];
function it() {
	return [
		y("type", "Type", "Filter", [
			{
				value: "lowpass",
				label: "Low-pass"
			},
			{
				value: "highpass",
				label: "High-pass"
			},
			{
				value: "bandpass",
				label: "Band-pass"
			},
			{
				value: "notch",
				label: "Notch"
			}
		], "lowpass", "Which part of the sound the filter keeps: low-pass keeps the lows, high-pass the highs, and band-pass a band in the middle. Notch removes a band.", "Low-pass darkens and warms, high-pass thins, band-pass sounds like a telephone, and a swept notch gives a hollow, phasey whoosh."),
		Xe(v("frequency", "Cutoff", "Filter", {
			min: 20,
			max: 2e4,
			default: 1200,
			curve: "log",
			unit: "Hz"
		}, "Where the filter starts to act on the whole instrument, after every layer is mixed.", "Sweep it slowly for the classic filter rise; an LFO on it gives a wah or a slow throb.")),
		Xe(v("Q", "Resonance", "Filter", {
			min: .1,
			max: 20,
			default: 1,
			curve: "log",
			unit: ""
		}, "How much the filter emphasizes the frequencies right at the cutoff.", "Higher values add a vocal, whistling peak that sings as the cutoff moves; very high values squeal."))
	];
}
function at() {
	return [
		v("distortion", "Drive", "Distortion", {
			min: 0,
			max: 1,
			default: .4,
			curve: "linear",
			step: .01,
			unit: "%"
		}, "How hard the sound is pushed into the waveshaper that clips its peaks.", "Low values add a warm, gritty edge like a tube amp; high values turn into a buzzy fuzz pedal."),
		y("oversample", "Quality", "Distortion", [
			{
				value: "none",
				label: "Off"
			},
			{
				value: "2x",
				label: "2×"
			},
			{
				value: "4x",
				label: "4×"
			}
		], "none", "Oversampling: runs the distortion at 2× or 4× the sample rate inside the pedal, so harsh overtones fold back less.", "Off has a gritty, aliased crunch that suits chip sounds; 2× and 4× sound cleaner and cost more processing."),
		Ye()
	];
}
function ot() {
	return [v("bits", "Bits", "Bitcrusher", {
		min: 1,
		max: 16,
		default: 4,
		curve: "linear",
		step: 1,
		unit: "bits"
	}, "How many volume steps the sound is rounded to; each bit doubles the number of steps.", "Around 8 bits sounds like an old console sample; 3 or 4 bits turn into a fizzy, broken-speaker crunch."), Ye()];
}
function st() {
	return [
		...et("Chorus", "Locks the chorus sweep to the song's tempo as a note length; off, it sweeps at a free speed in Hz.", "Synced, the shimmer swells and settles in time with the beat instead of drifting across it.", "One full sweep of the delayed copies, as a note length at the song's tempo.", "A bar or two gives a slow, even shimmer; 1/8 and shorter turn into a rhythmic warble."),
		Xe(v("frequency", "Rate", "Chorus", {
			min: .1,
			max: 20,
			default: 1.5,
			curve: "log",
			unit: "Hz"
		}, "How fast the chorus sweeps its delayed copies, in sweeps per second.", "Slow rates shimmer gently like a twelve-string; fast ones wobble toward vibrato.")),
		v("delayTime", "Delay time", "Chorus", {
			min: 2,
			max: 20,
			default: 3.5,
			curve: "log",
			unit: "ms"
		}, "How far behind the original the delayed copies sit before they sweep.", "Short delays give a tight shimmer; longer ones spread into a doubled, slightly detuned ensemble."),
		v("depth", "Depth", "Chorus", {
			min: 0,
			max: 1,
			default: .7,
			curve: "linear",
			step: .01,
			unit: "%"
		}, "How far the delayed copies sweep back and forth.", "Deeper settings make the pitch wobble more noticeably, from lush to seasick."),
		v("feedback", "Feedback", "Chorus", {
			min: 0,
			max: .9,
			default: 0,
			curve: "linear",
			step: .01,
			unit: "%"
		}, "How much of the chorus output is fed back into itself.", "A little adds a metallic, flanger-like edge; more makes it ring."),
		v("spread", "Width", "Chorus", {
			min: 0,
			max: 180,
			default: 180,
			curve: "linear",
			step: 1,
			unit: "°"
		}, "How far apart the left and right sweeps run, in degrees of their cycle.", "At 180 the two sides move opposite each other for a wide stereo image; at 0 the chorus sits in the middle."),
		Ye()
	];
}
function ct() {
	return [
		...et("Phaser", "Locks the phaser sweep to the song's tempo as a note length; off, it sweeps at a free speed in Hz.", "Synced, the swoosh peaks on the same beat every time, so it rides the groove.", "One full sweep of the notches up and back down, as a note length at the song's tempo.", "Two or four bars give a long jet swoosh across a phrase; 1/4 and shorter bubble in time."),
		Xe(v("frequency", "Rate", "Phaser", {
			min: .05,
			max: 20,
			default: .5,
			curve: "log",
			unit: "Hz"
		}, "How fast the phaser sweeps its notches up and down, in sweeps per second.", "Slow rates give the swooshing jet sound; fast ones turn into a bubbly warble.")),
		v("octaves", "Range", "Phaser", {
			min: 0,
			max: 6,
			default: 3,
			curve: "linear",
			step: .1,
			unit: "oct"
		}, "How many octaves the notches sweep above their starting frequency.", "Small ranges are subtle and throaty; wide ranges sweep dramatically from dark to bright."),
		v("baseFrequency", "Base frequency", "Phaser", {
			min: 50,
			max: 2e3,
			default: 350,
			curve: "log",
			unit: "Hz"
		}, "The lowest point of the sweep.", "Low values make the sweep growl through the body of the sound; high values keep it up in the sizzle."),
		Xe(v("Q", "Resonance", "Phaser", {
			min: .1,
			max: 20,
			default: 10,
			curve: "log",
			unit: ""
		}, "How sharp and pronounced the sweeping notches are.", "Higher values make the sweep whistle and stand out; lower values keep it soft.")),
		Ze(v("stages", "Stages", "Phaser", {
			min: 1,
			max: 12,
			default: 10,
			curve: "linear",
			step: 1,
			unit: ""
		}, "How many filter stages build the effect; more stages carve more notches.", "Few stages sound gentle and vintage; many sound deep and dramatic, and cost more processing.")),
		Ye()
	];
}
function lt() {
	return [
		...et("Tremolo", "Locks the pulses to the song's tempo as a note length; off, they run at a free speed in Hz.", "Synced, the volume chops in time with the drums, like a gated pad.", "The length of one volume pulse, as a note length at the song's tempo.", "1/8 and 1/16 give the rhythmic chop of trance gates and surf guitar; 1/4 dotted swings against the beat."),
		Xe(v("frequency", "Rate", "Tremolo", {
			min: .1,
			max: 40,
			default: 6,
			curve: "log",
			unit: "Hz"
		}, "How fast the volume pulses, in pulses per second.", "Around 4–8 Hz is the classic surf-amp shimmer; faster rates flutter like a helicopter.")),
		Xe(v("depth", "Depth", "Tremolo", {
			min: 0,
			max: 1,
			default: .5,
			curve: "linear",
			step: .01,
			unit: "%"
		}, "How far the volume dips on each pulse.", "Low values add a gentle pulse; at 100% the sound chops all the way to silence.")),
		y("type", "Shape", "Tremolo", rt, "sine", "The shape of each volume pulse.", "Sine is smooth and gentle; square chops hard like a gate, and sawtooth gives a pumping swell."),
		v("spread", "Width", "Tremolo", {
			min: 0,
			max: 180,
			default: 0,
			curve: "linear",
			step: 1,
			unit: "°"
		}, "How far apart the left and right pulses run, in degrees of their cycle.", "At 180 the sound bounces between the speakers like an auto-panner; at 0 both sides pulse together."),
		Ye()
	];
}
var ut = (e, t, n, r) => Xe(v(e, t, "EQ", {
	min: -24,
	max: 12,
	default: 0,
	curve: "linear",
	step: .1,
	drag: .5,
	unit: "dB"
}, n, r));
function dt() {
	return [
		ut("low", "Low gain", "Boosts or cuts everything below the low split.", "Cut it to stop a lead muddying the bass; boost it for a fatter bottom end."),
		ut("mid", "Mid gain", "Boosts or cuts the band between the two splits, where most of a sound's body lives.", "Cutting scoops the sound out like a metal guitar tone; boosting pushes it forward like a telephone."),
		ut("high", "High gain", "Boosts or cuts everything above the high split.", "Boost for air and sparkle; cut to tame a harsh, fizzy top."),
		v("lowFrequency", "Low split", "EQ", {
			min: 40,
			max: 1e3,
			default: 400,
			curve: "log",
			unit: "Hz"
		}, "Where the low band ends and the mid band begins.", "Lower settings let the low knob touch only the deep bass; higher ones reach into the warmth."),
		v("highFrequency", "High split", "EQ", {
			min: 1e3,
			max: 1e4,
			default: 2500,
			curve: "log",
			unit: "Hz"
		}, "Where the mid band ends and the high band begins.", "Lower settings let the high knob shape the bite of the sound; higher ones touch only the sheen.")
	];
}
function ft() {
	return [
		Xe(v("threshold", "Threshold", "Compressor", {
			min: -60,
			max: 0,
			default: -24,
			curve: "linear",
			step: .1,
			drag: .5,
			unit: "dB"
		}, "The level above which the compressor starts turning the sound down.", "Lower thresholds squash more of the sound, evening out loud and quiet notes.")),
		v("ratio", "Ratio", "Compressor", {
			min: 1,
			max: 20,
			default: 4,
			curve: "log",
			unit: ":1"
		}, "How strongly sound above the threshold is turned down: at 4:1, every 4 dB over comes out as 1 dB over.", "Low ratios are gentle glue; high ratios flatten peaks like a limiter."),
		v("attack", "Attack", "Compressor", {
			min: .001,
			max: .5,
			default: .003,
			curve: "log",
			unit: "s"
		}, "How quickly the compressor clamps down once the sound crosses the threshold.", "Slower attacks let the click at the start of each note through, which makes plucks and drums punchier."),
		v("release", "Release", "Compressor", {
			min: .01,
			max: 1,
			default: .25,
			curve: "log",
			unit: "s"
		}, "How quickly the compressor lets go once the sound falls back under the threshold.", "Short releases pump and breathe audibly; long ones hold the level smooth."),
		v("knee", "Knee", "Compressor", {
			min: 0,
			max: 40,
			default: 30,
			curve: "linear",
			step: 1,
			unit: "dB"
		}, "How gradually compression fades in around the threshold.", "A hard knee (low) grabs abruptly; a soft knee (high) eases in and sounds more natural.")
	];
}
var pt = 20, mt = 2, ht = 4;
60 / pt * mt, 60 / pt * ht;
var gt = .01, _t = 2e4, vt = (e) => e + 50 / 1e3, yt = (e) => W.filter((t) => t.quarters <= e).map(({ value: e, label: t }) => ({
	value: e,
	label: t
}));
function bt(e, t) {
	if (typeof e != "object" || !e || Array.isArray(e)) return e;
	let n = e, r = Object.hasOwn(n, "division") ? n.division : void 0, i = typeof r == "string" ? qe(r) : null;
	if (i === null || i <= t) return e;
	let a = W.filter((e) => e.quarters <= t).reduce((e, t) => t.quarters > e.quarters ? t : e);
	return {
		...n,
		division: a.value
	};
}
var xt = .25, St = 20 * Math.log10(Math.SQRT1_2), Ct = (e) => v("time", "Time", "Delay", {
	min: gt * 1e3,
	max: e * 1e3,
	default: 375,
	curve: "log",
	unit: "ms"
}, "The gap between echoes in milliseconds, free of the tempo.", "Under 100 ms the echo thickens the note into a slapback; past half a second it answers back like a canyon."), wt = (e) => v("toneHz", "Tone", "Delay", {
	min: 200,
	max: _t,
	default: e,
	curve: "log",
	unit: "Hz"
}, "A gentle low-pass in the repeats: every echo passes through it again, so each comes back darker than the last. Fully up, the repeats stay as bright as the note.", "Lower settings give the warm, fading repeats of a tape echo; fully up, every echo rings as clear as the first."), Tt = () => v("lowCut", "Low cut", "Delay", {
	min: 20,
	max: 2e3,
	default: 20,
	curve: "log",
	unit: "Hz"
}, "A gentle high-pass in the repeats, so each echo loses a little more bass. Fully down, it lets everything through.", "Raise it so echoes of a bass or kick stop muddying the low end; high settings thin the repeats to a telephone whisper."), Et = () => $e("pingPong", "Ping-pong", "Delay", "off", "Bounces the echoes between the speakers: the first comes back on the left, the next on the right, and so on.", "The repeats ricochet from side to side across a wide stereo field instead of stacking in the middle."), Dt = () => v("offset", "Stereo offset", "Delay", {
	min: 0,
	max: 50,
	default: 0,
	curve: "linear",
	step: .1,
	unit: "ms"
}, "How much later the right side's echoes arrive than the left's.", "A few milliseconds spreads the echoes wide without blurring the beat; more pulls them apart into a flam."), Ot = (e) => v("feedback", "Feedback", "Delay", {
	min: 0,
	max: .9,
	default: e,
	curve: "linear",
	step: .01,
	unit: "%"
}, "How much of each echo is fed back to make the next one.", "Low values give one or two repeats; high values keep echoing for a long time."), kt = (e) => et("Delay", "Locks the echoes to the song's tempo as a note length; off, the gap is a free time in milliseconds.", "Synced, the repeats land on the beat and follow every tempo change.", "The gap between echoes, locked to the song's tempo.", "A dotted eighth gives the galloping echo of countless lead lines; a quarter note sounds like a canyon answering back.", {
	synced: !0,
	division: "8n.",
	label: "Time",
	optional: !1,
	choices: yt(e)
}), At = (e) => {
	let t = Ye();
	return t.default = e, t;
};
function jt() {
	return [
		...kt(mt),
		Ct(6),
		Xe(Ot(.35)),
		Et(),
		wt(5e3),
		Tt(),
		Dt(),
		At(.3)
	];
}
var Mt = [{
	value: "freeverb",
	label: "Freeverb"
}, {
	value: "jc",
	label: "JC"
}], Nt = () => v("roomSize", "Size", "Reverb", {
	min: 0,
	max: .98,
	default: .7,
	curve: "linear",
	step: .01,
	unit: "%"
}, "How big the space is: how much of the sound each pass of the reverb's echoes feeds back into it.", "Small sizes sound like a tiled room; near the top the tail hangs on like a cathedral."), Pt = () => v("dampening", "Damping", "Reverb", {
	min: 200,
	max: 7e3,
	default: 3e3,
	curve: "log",
	unit: "Hz"
}, "Where a low-pass starts darkening what goes into the reverb, as soft walls soak up the highs.", "Low settings give a warm, velvet hall; high ones a bright, splashy plate."), Ft = (e) => v("preDelay", "Pre-delay", "Reverb", {
	min: 0,
	max: xt,
	default: e,
	curve: "linear",
	step: .001,
	unit: "s"
}, "A short gap before the reverb starts, as if the walls were farther away.", "A little pre-delay keeps notes crisp in front of the reverb instead of smearing into it."), It = "Freeverb sounds dense and even; JC rings brighter and a little metallic, like an old digital box.";
function Lt() {
	return [
		Ze(y("model", "Model", "Reverb", Mt, "freeverb", "Freeverb builds a smooth, damped room or hall from eight echoes per side; JC a brighter, cheaper room from four. Changing it rebuilds the reverb, so the old tail stops.", It)),
		Xe(Nt()),
		nt(Pt(), "model", ["freeverb"]),
		Ft(.01),
		At(.3)
	];
}
var Rt = {
	filter: it(),
	distortion: at(),
	bitcrusher: ot(),
	chorus: st(),
	phaser: ct(),
	tremolo: lt(),
	eq: dt(),
	compressor: ft(),
	delay: jt(),
	reverb: Lt()
};
function zt(e) {
	return Rt[e];
}
function Bt(e, t) {
	return Rt[e].find((e) => e.path === t);
}
function Vt(e, t) {
	if (e.params.sync !== "on") return null;
	let n = e.params.division;
	return 1 / Je(typeof n == "string" ? n : Ke, t);
}
function Ht(e, t) {
	return e.some((e) => e.params.sync === "on") ? e.map((e) => {
		let n = e.type === "delay" ? null : Vt(e, t);
		return n === null ? e : {
			...e,
			params: {
				...e.params,
				frequency: n
			}
		};
	}) : e;
}
function Ut(e, t, n) {
	let r = typeof e.division == "string" ? e.division : "8n.", i = typeof e.time == "number" && Number.isFinite(e.time) ? e.time : 375, a = e.sync === "off" ? i / 1e3 : Je(r, t), o = typeof e.offset == "number" && Number.isFinite(e.offset) ? Math.max(0, e.offset) / 1e3 : 0, s = Math.min(n, Math.max(gt, a));
	return [s, s + Math.min(o, 50 / 1e3)];
}
function Wt(e, t, n) {
	if (e === "lowpass" ? !(t < 2e4) : !(t > 20)) return [
		1,
		0,
		0
	];
	let r = Math.exp(-2 * Math.PI * Math.min(t, n / 2) / n);
	return e === "lowpass" ? [
		1 - r,
		0,
		r
	] : [
		(1 + r) / 2,
		-(1 + r) / 2,
		r
	];
}
var Gt = (e) => typeof e.toneHz == "number" ? e.toneHz : _t, Kt = (e) => typeof e.lowCut == "number" ? e.lowCut : 20;
function qt(e) {
	return e.pingPong === "on" || Gt(e) < 2e4 || Kt(e) > 20;
}
var Jt = [
	"reverb",
	"delay",
	"chorus"
], Yt = {
	reverb: "Reverb",
	delay: "Delay",
	chorus: "Chorus"
};
function Xt(e) {
	return typeof e == "string" && Jt.includes(e);
}
var Zt = ["freeverb", "jc"], Qt = (e) => tt(e === "lowCut" ? v("lowCut", "Low cut", "Reverb", {
	min: 20,
	max: 2e3,
	default: 20,
	curve: "log",
	unit: "Hz"
}, "A high-pass on what the reverb sends back. Fully down, it lets everything through.", "Raise it to keep the reverb out of the bass and kick, so the low end stays tight.") : v("highCut", "High cut", "Reverb", {
	min: 1e3,
	max: _t,
	default: _t,
	curve: "log",
	unit: "Hz"
}, "A low-pass on what the reverb sends back. Fully up, it lets everything through.", "Lower it for a dark, distant room that sits behind the mix instead of hissing over it.")), $t = {
	reverb: [
		tt(y("model", "Model", "Reverb", [{
			value: "room",
			label: "Room"
		}, ...Mt], "room", "Room plays a recorded-style room built from noise, the richest and heaviest; Freeverb is a smooth, damped hall from eight echoes per side; JC a brighter, cheaper room from four.", `Room sounds natural and smooth at any length. ${It}`)),
		nt(v("decay", "Decay", "Reverb", {
			min: .2,
			max: 12,
			default: 2.5,
			curve: "log",
			unit: "s"
		}, "How long the room keeps ringing after a sound stops. Changing it rebuilds the room, so expect a brief glitch.", "Short decays sound like a small room; long ones like a hall or a cave."), "model", ["room"]),
		Ft(.02),
		nt(tt(Nt()), "model", Zt),
		nt(tt(Pt()), "model", ["freeverb"]),
		Qt("lowCut"),
		Qt("highCut")
	],
	delay: [
		...kt(ht).map((e) => e.path === "sync" ? tt(e) : e),
		tt(Ct(12)),
		Ot(.35),
		tt(Et()),
		tt(wt(_t)),
		tt(Tt()),
		tt(Dt())
	],
	chorus: [
		...et("Chorus", "Locks the chorus sweep to the song's tempo as a note length; off, it sweeps at a free speed in Hz.", "Synced, the shimmer swells and settles in time with the beat instead of drifting across it.", "One full sweep of the delayed copies, as a note length at the song's tempo.", "A bar or two gives a slow, even shimmer; 1/8 and shorter turn into a rhythmic warble."),
		v("frequency", "Rate", "Chorus", {
			min: .1,
			max: 20,
			default: 1.5,
			curve: "log",
			unit: "Hz"
		}, "How fast the chorus sweeps its delayed copies, in sweeps per second.", "Slow rates shimmer gently; fast ones wobble toward vibrato."),
		v("delayTime", "Delay time", "Chorus", {
			min: 2,
			max: 20,
			default: 3.5,
			curve: "log",
			unit: "ms"
		}, "How far behind the original the delayed copies sit.", "Short delays give a tight shimmer; longer ones spread into a doubled ensemble."),
		v("depth", "Depth", "Chorus", {
			min: 0,
			max: 1,
			default: .7,
			curve: "linear",
			step: .01,
			unit: "%"
		}, "How far the delayed copies sweep back and forth.", "Deeper settings wobble the pitch more, from lush to seasick."),
		v("spread", "Width", "Chorus", {
			min: 0,
			max: 180,
			default: 180,
			curve: "linear",
			step: 1,
			unit: "°"
		}, "How far apart the left and right sweeps run.", "At 180 the chorus is as wide as it gets; at 0 it sits in the middle.")
	]
};
function en(e) {
	return $t[e];
}
function tn(e) {
	return Le($t[e], {});
}
function nn(e, t) {
	return Le($t[e], e === "delay" ? bt(t, ht) : t);
}
function rn(e, t) {
	let n = nn(e, t);
	for (let t of $t[e]) n[t.path] ??= t.default;
	return n;
}
var an = [
	"sine",
	"triangle",
	"square",
	"sawtooth"
], on = {
	shape: y("shape", "Shape", "LFO", rt, "sine", "The shape of the slow wave that turns the knobs it is connected to.", "Sine and triangle sweep smoothly back and forth; square flips between two settings, and sawtooth ramps up and snaps back."),
	division: y("division", "Rate", "LFO", Ge, Ke, "One full sweep, as a note length at the song's tempo.", "Longer divisions give slow evolving movement; short ones give rhythmic pulsing that stays in time with the song."),
	hz: v("hz", "Rate", "LFO", {
		min: .02,
		max: 20,
		default: 1,
		curve: "log",
		unit: "Hz"
	}, "Sweeps per second, independent of the tempo.", "Below 1 Hz the movement drifts slowly; around 5 Hz it becomes vibrato or tremolo territory."),
	depth: v("depth", "Depth", "LFO", {
		min: 0,
		max: 1,
		default: .5,
		curve: "linear",
		step: .01,
		unit: "%"
	}, "How far the LFO swings each connected knob, centered on its current setting.", "Small depths add subtle life; large ones swing the knob across most of its range."),
	delay: v("delay", "Delay", "LFO", {
		min: 0,
		max: 10,
		default: 0,
		curve: "linear",
		step: .01,
		clicks: "ladder",
		unit: "s"
	}, "How long each note holds its pitch still before this LFO's wobble starts. The wobble's timing stays shared by every note; only when it reaches each one changes. Knobs other than pitch ignore it.", "A held note that sings straight, then blooms into vibrato, like a trumpet or a singer."),
	fade: v("fade", "Fade", "LFO", {
		min: 0,
		max: 10,
		default: 0,
		curve: "linear",
		step: .01,
		clicks: "ladder",
		unit: "s"
	}, "How long each note's wobble takes to grow from nothing to full depth once Delay is over. Knobs other than pitch ignore it.", "Zero snaps the vibrato in at full depth; a second or so lets it swell in gently."),
	connectionDepth: v("depth", "Amount", "LFO", {
		min: -1,
		max: 1,
		default: 1,
		curve: "linear",
		step: .01,
		unit: ""
	}, "How much of this LFO's swing reaches this one knob, on top of the LFO's overall Depth. Negative values invert it.", "Run two knobs at opposite amounts and one rises while the other falls.")
};
function sn(e, t) {
	return e.sync ? 1 / Je(e.division, t) : Number.isFinite(e.hz) ? Math.min(on.hz.max, Math.max(on.hz.min, e.hz)) : on.hz.default;
}
var cn = {
	division: y("division", "Rate", "Repeat", Ge, "16n", "How often a held note strikes again, as a note length on the song's grid. The first strike is the key press; the rest land on the beat.", "A 1/16 roll locks in with the drums; 1/32 at a fast tempo blurs into a buzz."),
	hz: v("hz", "Rate", "Repeat", {
		min: .5,
		max: 40,
		default: 8,
		curve: "log",
		unit: "Hz"
	}, "Strikes per second while a note is held, counted from the moment each key goes down, like the old organs' Repeat tab.", "Around 8 Hz a banjo goes plink, plink, plink; past 25 Hz the strikes run together into a mechanical, pitched buzz.")
};
function ln(e, t) {
	return e.sync ? 1 / Je(e.division, t) : Number.isFinite(e.hz) ? Math.min(cn.hz.max, Math.max(cn.hz.min, e.hz)) : cn.hz.default;
}
function un(e) {
	if (typeof e != "object" || !e || Array.isArray(e)) return null;
	let t = e, n = G(t, "division");
	return {
		on: G(t, "on") === !0,
		sync: G(t, "sync") === !0,
		division: typeof n == "string" && qe(n) !== null ? n : cn.division.default,
		hz: xn(G(t, "hz"), cn.hz.min, cn.hz.max, cn.hz.default)
	};
}
var dn = {
	kind: "number",
	path: "volume",
	label: "Level",
	group: "Layer",
	min: -60,
	max: 6,
	default: 0,
	curve: "linear",
	step: .1,
	unit: "dB",
	modulatable: !0,
	tip: "How loud this layer is against the others.",
	listenFor: "An LFO here makes the layer swell and fade, a slow tremolo on just this part of the sound."
};
function fn(e, t) {
	return `layer:${e}:${t}`;
}
function pn(e, t) {
	return `fx:${e}:${t}`;
}
function mn(e) {
	if (typeof e != "string") return null;
	let t = e.indexOf(":"), n = t < 0 ? -1 : e.indexOf(":", t + 1);
	if (n < 0) return null;
	let r = e.slice(0, t), i = e.slice(t + 1, n), a = e.slice(n + 1);
	if (!i || !a) return null;
	if (r === "layer") {
		let e = Number(i);
		return Number.isInteger(e) && e >= 0 && String(e) === i ? {
			kind: r,
			layer: e,
			path: a
		} : null;
	}
	return r === "fx" ? {
		kind: r,
		effectId: i,
		path: a
	} : null;
}
function hn(e, t) {
	let n = mn(t);
	if (!n) return null;
	if (n.kind === "layer") {
		let t = e.layers[n.layer];
		if (!t) return null;
		if (n.path === "volume") return dn;
		let r = Ne(t.voiceType, n.path);
		return r?.kind === "number" && Te(t.voiceType, n.path) ? r : null;
	}
	let r = e.effects?.find((e) => e.id === n.effectId), i = r ? Bt(r.type, n.path) : void 0;
	return i?.kind === "number" && i.modulatable ? i : null;
}
function gn(e, t) {
	let n = hn(e, t), r = mn(t);
	if (!n || !r) return null;
	let i;
	if (r.kind === "layer") {
		let t = e.layers[r.layer];
		i = r.path === "volume" ? t.volume : t.params[r.path];
	} else i = e.effects.find((e) => e.id === r.effectId).params[r.path];
	return typeof i == "number" && Number.isFinite(i) ? i : n.default;
}
function _n(e, t) {
	let n = hn(e, t);
	return n && mn(t)?.kind === "layer" && n.unit === "cents" && n.curve === "linear" ? (n.max - n.min) / 2 : null;
}
function vn(e) {
	return (e.delay ?? 0) > 0 || (e.fade ?? 0) > 0;
}
function yn(e, t, n) {
	let r = je(e, t), i = Math.min(1, Math.abs(Number.isFinite(n) ? n : 0)) / 2, a = Me(e, r - i), o = Me(e, r + i);
	if (t > e.max || t < e.min) {
		if (e.curve === "log" && e.min > 0 && t > 0) {
			let n = (e.max / e.min) ** i;
			[a, o] = [t / n, t * n];
		} else {
			let n = i * (e.max - e.min);
			[a, o] = [t - n, t + n];
		}
	}
	return n < 0 ? [o, a] : [a, o];
}
var G = (e, t) => Object.hasOwn(e, t) ? e[t] : void 0;
function bn(e) {
	if (typeof e != "string") return null;
	let t = e.trim();
	return t.length > 0 && t.length <= 64 && !t.includes(":") && ![
		"__proto__",
		"prototype",
		"constructor"
	].includes(t) ? t : null;
}
var xn = (e, t, n, r) => typeof e == "number" && Number.isFinite(e) ? Math.min(n, Math.max(t, e)) : r;
function Sn(e) {
	if (typeof e != "object" || !e || Array.isArray(e)) return null;
	let t = e, n = bn(G(t, "id")), r = G(t, "type");
	if (n === null || !We(r)) return null;
	let i = r === "delay" ? bt(G(t, "params"), mt) : G(t, "params");
	return {
		id: n,
		type: r,
		bypass: G(t, "bypass") === !0,
		params: Le(Rt[r], i)
	};
}
function Cn(e, t) {
	if (typeof e != "object" || !e || Array.isArray(e)) return null;
	let n = e, r = bn(G(n, "id"));
	if (r === null) return null;
	let i = G(n, "shape"), a = G(n, "division"), o = [], s = G(n, "connections");
	if (Array.isArray(s)) for (let e of s.slice(0, 64)) {
		if (o.length >= 16) break;
		if (typeof e != "object" || !e) continue;
		let n = G(e, "target");
		typeof n == "string" && t(n) && !o.some((e) => e.target === n) && o.push({
			target: n,
			depth: xn(G(e, "depth"), -1, 1, 1)
		});
	}
	let c = xn(G(n, "delay"), 0, 10, 0), l = xn(G(n, "fade"), 0, 10, 0);
	return {
		id: r,
		shape: an.includes(i) ? i : "sine",
		sync: G(n, "sync") !== !1,
		division: typeof a == "string" && qe(a) !== null ? a : on.division.default,
		hz: xn(G(n, "hz"), on.hz.min, on.hz.max, on.hz.default),
		depth: xn(G(n, "depth"), 0, 1, on.depth.default),
		...c > 0 ? { delay: c } : {},
		...l > 0 ? { fade: l } : {},
		connections: o
	};
}
function wn(e) {
	let t = [];
	if (!Array.isArray(e)) return t;
	for (let n of e.slice(0, 24)) {
		if (t.length >= 6) break;
		let e = Sn(n);
		e && !t.some((t) => t.id === e.id) && t.push(e);
	}
	return t;
}
function Tn(e, t) {
	let n = [];
	if (!Array.isArray(e)) return n;
	let r = /* @__PURE__ */ new Set(), i = (e) => !r.has(e) && hn(t, e) !== null;
	for (let t of e.slice(0, 12)) {
		if (n.length >= 3) break;
		let e = Cn(t, i);
		if (e && !n.some((t) => t.id === e.id)) {
			for (let t of e.connections) r.add(t.target);
			n.push(e);
		}
	}
	return n;
}
//#endregion
//#region src/engine/formant-voice.ts
function En() {
	let { "envelope.attack": e, "envelope.release": t, ...n } = Pe("FormantVoice");
	return Dn({
		...n,
		attack: e,
		release: t
	}, {});
}
function Dn(e, t) {
	let n = { ...e }, r = n;
	for (let [e, i] of Object.entries(t)) if (e === "envelope" && typeof i == "object" && i) {
		let e = i;
		typeof e.attack == "number" && (n.attack = e.attack), typeof e.release == "number" && (n.release = e.release);
	} else Object.hasOwn(r, e) && typeof i == typeof r[e] && (r[e] = i);
	return n;
}
var On = .35, kn = .47, An = 1.6, jn = .12, Mn = 6e3, Nn = .006, Pn = .05, Fn = Array.from({ length: 40 }, (e, t) => 1 / (t + 1) ** 1.6);
function In(e) {
	return 1200 * Math.log2(Math.min(2, Math.max(.5, e * 2)));
}
var Ln = class {
	osc;
	tilt;
	breathSig;
	shiftSig;
	vibLfo;
	Tone;
	p;
	nodes = [];
	srcGain;
	puff;
	formants;
	amp;
	env;
	cFilter;
	cGain;
	vibDepth;
	noise;
	rough = null;
	running = !1;
	sleepTimer = null;
	source = "";
	lastHz = 0;
	curHz = 0;
	constructor(e, t) {
		this.Tone = e, this.p = Dn(En(), t);
		let n = this.p, r = (e) => (this.nodes.push(e), e);
		this.osc = r(new e.Oscillator({
			type: "sawtooth",
			frequency: 220,
			detune: n.detune
		})), this.tilt = r(new e.BiquadFilter({
			type: "lowpass",
			frequency: n.brightness,
			Q: .7
		})), this.srcGain = r(new e.Gain(1));
		let i = r(new e.Gain(1));
		this.osc.connect(this.tilt), this.tilt.connect(this.srcGain), this.srcGain.connect(i);
		let a = r(new e.Noise("white"));
		this.breathSig = r(new e.Signal(n.breath));
		let o = r(new e.Gain(0));
		this.puff = r(new e.Gain(On)), this.breathSig.connect(o.gain), a.connect(o), o.connect(this.puff), this.puff.connect(i);
		let s = r(new e.Gain(-.5));
		this.breathSig.connect(s), s.connect(this.srcGain.gain), this.amp = r(new e.Gain(0)), this.env = r(new e.Gain(0)), this.shiftSig = r(new e.Signal(n.formantShift));
		let c = r(new e.Gain(.5)), l = r(new e.WaveShaper(In, 1024));
		this.shiftSig.connect(c), c.connect(l), this.formants = [
			0,
			1,
			2,
			3
		].map(() => {
			let t = r(new e.BiquadFilter({
				type: "bandpass",
				frequency: 500,
				Q: 8
			})), n = r(new e.Gain(0));
			return i.connect(t), t.connect(n), n.connect(this.amp), l.connect(t.detune), {
				filter: t,
				gain: n
			};
		}), this.amp.connect(this.env), this.cFilter = r(new e.BiquadFilter({
			type: "bandpass",
			frequency: 3e3,
			Q: 2.5
		})), this.cGain = r(new e.Gain(0)), a.connect(this.cFilter), this.cFilter.connect(this.cGain), this.cGain.connect(this.env), this.vibLfo = r(new e.LFO({
			frequency: n.vibRate,
			min: -1,
			max: 1
		})), this.vibDepth = r(new e.Gain(0)), this.vibLfo.connect(this.vibDepth), this.vibDepth.connect(this.osc.detune), this.noise = a, this.applySource(), this.applyRoughness();
	}
	wake(e) {
		this.cancelSleep(), !this.running && (this.running = !0, this.osc.start(e), this.noise.start(e), this.vibLfo.start(e), this.rough?.lfo.start(e));
	}
	sleepAfter(e) {
		this.cancelSleep();
		let t = this.Tone.getContext();
		typeof t.setTimeout == "function" && (this.sleepTimer = t.setTimeout(() => {
			if (this.sleepTimer = null, !this.running) return;
			let e = this.Tone.immediate();
			this.running = !1, this.osc.stop(e), this.noise.stop(e), this.vibLfo.stop(e), this.rough?.lfo.stop(e);
		}, Math.max(0, e - this.Tone.immediate())));
	}
	cancelSleep() {
		this.sleepTimer !== null && (this.Tone.getContext().clearTimeout(this.sleepTimer), this.sleepTimer = null);
	}
	get awake() {
		return this.running;
	}
	connect(e) {
		return this.env.connect(e), this;
	}
	set(e) {
		let t = Dn(this.p, e), n = this.p;
		return this.p = t, t.brightness !== n.brightness && this.tilt.frequency.rampTo(t.brightness, .05), t.breath !== n.breath && this.breathSig.rampTo(t.breath, .05), t.formantShift !== n.formantShift && this.shiftSig.rampTo(t.formantShift, .05), t.vibRate !== n.vibRate && this.vibLfo.frequency.rampTo(t.vibRate, .05), t.detune !== n.detune && this.osc.detune.rampTo(t.detune, .05), this.applySource(), this.applyRoughness(), this;
	}
	applySource() {
		let e = this.p.source === "saw" ? "saw" : "glottal";
		e !== this.source && (this.source = e, e === "saw" ? this.osc.type = "sawtooth" : this.osc.partials = Fn);
	}
	applyRoughness() {
		let e = Math.min(1, Math.max(0, this.p.roughness)), t = 30 + 30 * e;
		if (e <= 0) {
			if (!this.rough) return;
			this.amp.disconnect(this.rough.gain), this.amp.connect(this.env), this.rough.lfo.dispose(), this.rough.gain.dispose(), this.rough = null;
			return;
		}
		if (this.rough) {
			if (this.rough.amount === e) return;
			this.rough.amount = e, this.rough.lfo.min = 1 - e, this.rough.lfo.frequency.rampTo(t, .05);
			return;
		}
		let n = new this.Tone.Gain(1), r = new this.Tone.LFO({
			frequency: t,
			type: "square",
			min: 1 - e,
			max: 1
		});
		r.connect(n.gain), this.amp.disconnect(this.env), this.amp.connect(n), n.connect(this.env), this.running && r.start(this.Tone.immediate()), this.rough = {
			gain: n,
			lfo: r,
			amount: e
		};
	}
	sing(e, t, n, r) {
		this.wake(t);
		let a = this.p, o = l(a.seed, r.key ?? r.index, r.midi), { syllable: s, manual: c } = d({
			mode: a.syllableMode,
			set: a.syllableSet,
			vowelA: a.vowelA,
			vowelB: a.vowelB,
			randomness: a.randomness
		}, f(r, a.chordSyllables), o, r.syllable), u = e * 2 ** ((o() - .5) * 2 * a.randomness * 25 / 1200), m = 1 + (o() - .5) * .1 * a.randomness, g = a.formantShift * m, _ = h(s.a, a.voiceMix, m), v = h(s.b, a.voiceMix, m), y = _.map((e, t) => e.map((e, n) => e + (v[t][n] - e) * a.morph)), b = a.consonant, x = !c && b > .02 && s.c ? i[s.c] ?? null : null, S = null, C = null;
		if (x?.vowel) {
			let e = h(x.vowel, a.voiceMix, m);
			S = e.map((e) => e[0]), C = e.map((e) => e[1]);
		} else x?.locus && (S = x.locus.map((e) => e * m), C = x.lg ? x.lg.map(p) : _.map((e) => e[1]));
		let w = x ? Math.max(.015, x.trans * (.4 + .6 * b)) : 0, T = x?.vot ?? 0, E = t + .004 + T, D = E + w, O = D + .1, k = O + a.morphTime, A = this.osc.frequency;
		A.cancelAndHoldAtTime(t);
		let j = A.getValueAtTime(t), M = typeof j == "number" && Number.isFinite(j) ? j : 0, N = u;
		a.scoop > 0 ? N = u * 2 ** (-a.scoop / 1200) : a.portamento > 0 && this.lastHz > 0 && (N = M > 0 ? M : this.lastHz), A.setValueAtTime(N, t), N !== u && A.exponentialRampToValueAtTime(u, t + Math.max(.02, a.portamento)), this.lastHz = u, this.curHz = u;
		let P = this.vibDepth.gain;
		P.cancelAndHoldAtTime(t), P.setValueAtTime(0, t), P.setValueAtTime(0, t + a.vibDelay), P.linearRampToValueAtTime(a.vibDepth, t + a.vibDelay + .3), this.formants.forEach((e, n) => {
			let [r, i, o] = _[n], s = Math.max(1, r * a.formantShift / (o * a.bandwidth)), c = e.filter.frequency, l = e.gain.gain;
			e.filter.Q.cancelAndHoldAtTime(t), e.filter.Q.setValueAtTime(s, t), c.cancelAndHoldAtTime(t), l.cancelAndHoldAtTime(t), c.setValueAtTime(S ? S[n] : r, t), l.setValueAtTime((C ? C[n] : i) * An, t), c.linearRampToValueAtTime(r, D), l.linearRampToValueAtTime(i * An, D), a.morph > .01 && (c.setValueAtTime(r, O), c.linearRampToValueAtTime(y[n][0], k), l.setValueAtTime(i * An, O), l.linearRampToValueAtTime(y[n][1] * An, k));
		});
		let F = this.amp.gain;
		if (F.cancelAndHoldAtTime(t), F.linearRampToValueAtTime(0, t + .004), x?.kind === "nasal") {
			let e = t + .004 + Math.max(.016, a.attack);
			F.linearRampToValueAtTime(1 - .65 * b, e), F.linearRampToValueAtTime(1, Math.max(D, e + .01));
		} else F.setValueAtTime(0, E), F.linearRampToValueAtTime(1, E + Math.max(.004, a.attack));
		let I = this.env.gain;
		I.cancelAndHoldAtTime(t), I.linearRampToValueAtTime(.5 + .5 * n, t + .005);
		let L = this.puff.gain;
		L.cancelAndHoldAtTime(t), L.setValueAtTime(kn, t), L.linearRampToValueAtTime(On, t + .15);
		let R = this.cGain.gain;
		if (R.cancelAndHoldAtTime(t), R.linearRampToValueAtTime(0, t + Nn), x?.burst) {
			let [e, n, r] = x.burst, i = t + r + T, a = Math.min(Mn, e * Math.sqrt(g));
			this.cFilter.frequency.cancelAndHoldAtTime(t), this.cFilter.Q.cancelAndHoldAtTime(t), this.cFilter.frequency.linearRampToValueAtTime(a, t + Nn), this.cFilter.Q.linearRampToValueAtTime(n, t + Nn), R.linearRampToValueAtTime(jn * b, t + Nn * 2), R.exponentialRampToValueAtTime(1e-4, Math.max(i, t + Nn * 3)), R.linearRampToValueAtTime(0, Math.max(i, t + Nn * 3) + Nn);
		}
	}
	release(e) {
		let t = this.p, n = this.env.gain;
		if (n.cancelAndHoldAtTime(e), n.linearRampToValueAtTime(0, e + t.release), t.pitchDrop > 0 && this.curHz > 0) {
			let n = this.osc.frequency;
			n.cancelAndHoldAtTime(e), n.exponentialRampToValueAtTime(this.curHz * 2 ** (-t.pitchDrop / 1200), e + t.release);
		}
		let r = this.cGain.gain;
		r.cancelAndHoldAtTime(e), r.linearRampToValueAtTime(0, e + Nn), this.sleepAfter(e + Math.max(t.release, Nn) + Pn);
	}
	cut(e) {
		let t = [
			this.osc.frequency,
			this.vibDepth.gain,
			this.amp.gain,
			this.env.gain,
			this.puff.gain,
			this.cGain.gain,
			this.cFilter.frequency,
			this.cFilter.Q
		];
		for (let e of this.formants) t.push(e.filter.frequency, e.filter.Q, e.gain.gain);
		for (let n of t) n.cancelAndHoldAtTime(e);
	}
	dispose() {
		this.cancelSleep(), this.rough &&= (this.rough.lfo.dispose(), this.rough.gain.dispose(), null);
		for (let e of this.nodes) e.dispose();
		this.nodes.length = 0;
	}
}, Rn = 1e-10;
function zn(e, t) {
	t.channelCount = 2, t.channelCountMode = "explicit";
	let n = new e.Signal(Rn);
	return n.connect(t), () => void n.dispose();
}
//#endregion
//#region src/engine/tone-space.ts
var Bn = (e, t, n) => {
	let r = e[t];
	return typeof r == "number" && Number.isFinite(r) ? r : n;
}, Vn = /* @__PURE__ */ new WeakMap();
function Hn(e) {
	let t = Vn.get(e);
	if (t) return t;
	let n = e.ToneAudioNode, r = () => e.getContext();
	class i extends n {
		name = "Echo";
		input = new e.Gain(1);
		output = new e.Merge();
		feedback;
		#e = new e.Split(2);
		#t = [new e.Gain(1), new e.Gain(1)];
		#n;
		#r = [new e.Gain(0), new e.Gain(0)];
		#i = [new e.Gain(1), new e.Gain(1)];
		#a = new e.Gain(0);
		#o = [new e.Gain(1), new e.Gain(1)];
		#s = [new e.Gain(0), new e.Gain(0)];
		#c = [[], []];
		#l = ["", ""];
		#u;
		constructor(t, n, r) {
			super(), this.#u = r, this.#n = [0, 1].map(() => new e.Delay({
				delayTime: .25,
				maxDelay: vt(r)
			})), this.feedback = new e.Signal({
				value: Bn(t, "feedback", .35),
				units: "normalRange"
			}), this.input.connect(this.#e), this.#e.connect(this.#i[0], 0, 0), this.#e.connect(this.#i[1], 1, 0), this.#e.connect(this.#a, 1, 0), this.#a.connect(this.#t[0]);
			for (let e of [0, 1]) {
				let t = +(e === 0);
				this.#i[e].connect(this.#t[e]), this.feedback.connect(this.#r[e].gain), this.#n[e].connect(this.output, 0, e), this.#n[e].connect(this.#r[e]), this.#r[e].fan(this.#o[e], this.#s[e]), this.#o[e].connect(this.#t[e]), this.#s[e].connect(this.#t[t]);
			}
			this.apply(t, n);
		}
		#d(t, n) {
			let i = JSON.stringify(n);
			if (i === this.#l[t]) return;
			this.#l[t] = i;
			let a = this.#t[t], o = this.#n[t];
			a.disconnect();
			for (let e of this.#c[t]) e.disconnect();
			let s = n.map(([e, t, n]) => r().createIIRFilter([e, t], [1, -n])), c = a;
			for (let t of s) e.connect(c, t), c = t;
			e.connect(c, o), this.#c[t] = s;
		}
		apply(e, t) {
			let [n, i] = Ut(e, t, this.#u);
			this.#n[0].delayTime.value = n, this.#n[1].delayTime.value = i, this.feedback.value = Bn(e, "feedback", .35);
			let a = e.pingPong === "on";
			this.#i[0].gain.value = a ? .5 : 1, this.#a.gain.value = a ? .5 : 0, this.#i[1].gain.value = +!a;
			for (let e of [0, 1]) this.#o[e].gain.value = +!a, this.#s[e].gain.value = +!!a;
			let o = r().sampleRate, s = [Wt("lowpass", Gt(e), o), Wt("highpass", Kt(e), o)].filter((e) => e[2] !== 0);
			this.#d(0, s), this.#d(1, s);
		}
		dispose() {
			super.dispose();
			for (let e of this.#c.flat()) e.disconnect();
			for (let e of [
				this.feedback,
				this.#e,
				...this.#t,
				...this.#n,
				...this.#r,
				...this.#i,
				this.#a,
				...this.#o,
				...this.#s
			]) e.dispose();
			return this;
		}
	}
	class a extends n {
		name = "Room";
		input = new e.Gain(1);
		output = new e.Gain(1);
		#e = new e.Delay({
			delayTime: 0,
			maxDelay: xt
		});
		#t;
		constructor(t) {
			super();
			let n = Bn(t, "roomSize", .7);
			this.#t = t.model === "jc" ? new e.JCReverb({
				roomSize: n,
				wet: 1
			}) : new e.Freeverb({
				roomSize: n,
				dampening: Bn(t, "dampening", 3e3),
				wet: 1
			}), this.input.chain(this.#e, this.#t, this.output), this.apply(t);
		}
		get roomSize() {
			return this.#t.roomSize;
		}
		apply(t) {
			if (this.#e.delayTime.value = Math.min(xt, Math.max(0, Bn(t, "preDelay", .01))), this.#t.roomSize.value = Bn(t, "roomSize", .7), this.#t instanceof e.Freeverb) {
				let e = Bn(t, "dampening", 3e3);
				this.#t.dampening !== e && (this.#t.dampening = e);
			}
		}
		dispose() {
			return super.dispose(), this.#e.dispose(), this.#t.dispose(), this;
		}
	}
	class o extends n {
		name = "ReturnCut";
		input = new e.Gain(1);
		output = new e.Gain(1);
		#e = [];
		#t = "";
		constructor(e) {
			super(), this.apply(e);
		}
		apply(t) {
			let n = Bn(t, "lowCut", 20), i = Bn(t, "highCut", _t), a = [];
			n > 20 && a.push(["highpass", n]), i < 2e4 && a.push(["lowpass", i]);
			let o = a.map(([e]) => e).join();
			if (o === this.#t) {
				a.forEach(([, e], t) => this.#e[t].frequency.value = e);
				return;
			}
			this.#t = o, this.input.disconnect();
			for (let e of this.#e) e.disconnect();
			this.#e = a.map(([e, t]) => {
				let n = r().createBiquadFilter();
				return n.type = e, n.frequency.value = t, n.Q.value = St, n;
			});
			let s = this.input;
			for (let t of [...this.#e, this.output]) e.connect(s, t), s = t;
		}
		dispose() {
			super.dispose();
			for (let e of this.#e) e.disconnect();
			return this;
		}
	}
	class s extends n {
		name = "SpacePedal";
		input = new e.Gain(1);
		#e;
		output;
		core;
		constructor(t, n) {
			super(), this.core = t, this.#e = this.output = new e.CrossFade(Bn(n, "wet", .3)), this.input.fan(this.#e.a, t), t.connect(this.#e.b);
		}
		get wet() {
			return this.#e.fade;
		}
		apply(e, t) {
			this.wet.value = Bn(e, "wet", .3), this.core.apply(e, t);
		}
		dispose() {
			return super.dispose(), this.core.dispose(), this;
		}
	}
	class c extends s {
		get feedback() {
			return this.core.feedback;
		}
	}
	class l extends s {
		get roomSize() {
			return this.core.roomSize;
		}
	}
	let u = {
		echo: (e, t, n) => new i(e, t, n),
		room: (e) => new a(e),
		returnCut: (e) => new o(e),
		delayPedal: (e, t) => new c(new i(e, t, 6), e),
		reverbPedal: (e) => new l(new a(e), e)
	};
	return Vn.set(e, u), u;
}
var Un = (e, t, n, r) => Hn(e).echo(t, n, r), Wn = (e, t) => Hn(e).room(t), Gn = (e, t) => Hn(e).returnCut(t), Kn = (e, t, n) => Hn(e).delayPedal(t, n), qn = (e, t) => Hn(e).reverbPedal(t);
function Jn(e) {
	return typeof e == "object" && !!e && typeof e.apply == "function";
}
//#endregion
//#region src/engine/drum-roles.ts
var Yn = {
	low: 0,
	mid: 1,
	high: 2
}, Xn = {
	27: "snare",
	28: "snare",
	29: "snare",
	30: "snare",
	31: "snare",
	32: "wood",
	33: "wood",
	34: "bell",
	35: "kick",
	36: "kick",
	37: "rim",
	38: "snare",
	39: "clap",
	40: "snare",
	41: "tom",
	42: "closed-hat",
	43: "tom",
	44: "closed-hat",
	45: "tom",
	46: "open-hat",
	47: "tom",
	48: "tom",
	49: "crash",
	50: "tom",
	51: "ride",
	52: "crash",
	53: "ride",
	54: "tambourine",
	55: "crash",
	56: "bell",
	57: "crash",
	59: "ride",
	60: "hand",
	61: "hand",
	62: "hand",
	63: "hand",
	64: "hand",
	65: "timbale",
	66: "timbale",
	67: "bell",
	68: "bell",
	69: "shaker",
	70: "shaker",
	73: "shaker",
	74: "shaker",
	75: "wood",
	76: "wood",
	77: "wood",
	80: "triangle",
	81: "triangle",
	82: "shaker",
	83: "tambourine",
	84: "triangle",
	85: "wood",
	86: "hand",
	87: "hand",
	88: "bass",
	89: "bass",
	90: "bass",
	91: "bass"
};
function Zn(e) {
	return Xn[e] ?? "effect";
}
var Qn = /* @__PURE__ */ new Set([
	41,
	43,
	64,
	86,
	87
]), $n = {
	kick: "low",
	snare: "mid",
	rim: "mid",
	clap: "mid",
	"closed-hat": "high",
	"open-hat": "high",
	crash: "high",
	ride: "high",
	tom: "mid",
	hand: "mid",
	timbale: "mid",
	bell: "high",
	shaker: "high",
	tambourine: "high",
	wood: "high",
	triangle: "high",
	bass: "low",
	effect: "high"
};
function er(e, t) {
	return t ? $n[t] : Qn.has(e) ? "low" : $n[Zn(e)];
}
var tr = {
	27: 50,
	28: 50,
	29: 50,
	30: 50,
	31: 50,
	35: 20,
	36: 22,
	86: 30,
	87: 31,
	41: 35,
	43: 38,
	45: 42,
	64: 45,
	47: 46,
	38: 50,
	40: 50,
	48: 50,
	63: 52,
	39: 52,
	62: 53,
	50: 54,
	37: 55,
	61: 58,
	66: 60,
	60: 62,
	65: 64
};
function nr(e) {
	return tr[e] ?? e;
}
var rr = {
	kick: [
		"tom",
		"hand",
		"timbale"
	],
	snare: [
		"rim",
		"clap",
		"timbale",
		"tom",
		"hand"
	],
	rim: [
		"snare",
		"wood",
		"clap",
		"timbale",
		"bell",
		"hand"
	],
	clap: [
		"snare",
		"rim",
		"timbale",
		"tambourine",
		"hand"
	],
	"closed-hat": [
		"ride",
		"shaker",
		"tambourine",
		"open-hat"
	],
	"open-hat": [
		"ride",
		"closed-hat",
		"crash",
		"tambourine",
		"shaker"
	],
	crash: ["ride", "open-hat"],
	ride: [
		"closed-hat",
		"crash",
		"open-hat",
		"bell"
	],
	tom: [
		"hand",
		"timbale",
		"snare"
	],
	hand: [
		"timbale",
		"tom",
		"snare",
		"rim",
		"wood"
	],
	timbale: [
		"hand",
		"tom",
		"rim",
		"snare"
	],
	bell: [
		"ride",
		"wood",
		"triangle",
		"closed-hat"
	],
	shaker: [
		"closed-hat",
		"tambourine",
		"ride"
	],
	tambourine: [
		"shaker",
		"open-hat",
		"closed-hat"
	],
	wood: [
		"bell",
		"closed-hat",
		"ride",
		"triangle"
	],
	triangle: [
		"bell",
		"ride",
		"closed-hat",
		"wood",
		"shaker",
		"tambourine"
	],
	bass: [],
	effect: [
		"wood",
		"bell",
		"shaker",
		"tambourine"
	]
};
function ir(e) {
	return !!e?.kit && Array.isArray(e.kit.pads);
}
function ar(e) {
	return e.layers.slice(0, ir(e) ? 96 : 3);
}
function or(e, t) {
	return typeof e == "number" && Number.isFinite(e) ? Math.min(127, Math.max(0, Math.round(e))) : t;
}
function sr(e, t, n = () => !0) {
	let r = typeof e == "object" && e && !Array.isArray(e) ? e : {}, i = or(Object.hasOwn(r, "note") ? r.note : void 0, t), a = Object.hasOwn(r, "name") ? r.name : void 0, o = typeof a == "string" && a.replace(/[\u0000-\u001f\u007f]/g, " ").trim() ? a.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 24) : br(i), s = Object.hasOwn(r, "layers") ? r.layers : void 0, c = Array.isArray(s) ? [...new Set(s.filter((e) => typeof e == "number" && Number.isInteger(e) && e >= 0 && n(e)))].slice(0, 3) : [], l = {
		name: o,
		note: i,
		pitch: or(Object.hasOwn(r, "pitch") ? r.pitch : void 0, i),
		layers: c
	}, u = Object.hasOwn(r, "choke") ? r.choke : void 0;
	return typeof u == "number" && Number.isInteger(u) && u >= 1 && u <= 8 && (l.choke = u), Object.hasOwn(r, "follow") && r.follow === !0 && (l.follow = !0), l;
}
function cr(e) {
	return typeof e == "number" && Number.isInteger(e) && e >= 0 && e <= 11 ? e : null;
}
function lr(e, t) {
	let n = ((t - e) % 12 + 12) % 12;
	return n > 5 ? n - 12 : n;
}
function ur(e, t) {
	return t.layers.some((t) => {
		let n = e.layers[t];
		return !!n && Ne(n.voiceType, "transpose")?.kind === "number";
	});
}
function dr(e) {
	if (!e.kit) return;
	let t = cr(e.kit.home);
	if (t !== null) return t;
	let n = e.kit.pads.filter((t) => t.follow && ur(e, t)).map((e) => e.pitch);
	return n.length > 0 ? Math.min(...n) % 12 : void 0;
}
function fr(e, t, n) {
	if (!e.follow || typeof n != "number" || !Number.isFinite(n)) return e.pitch;
	let r = typeof t == "number" && Number.isFinite(t) ? t : e.pitch;
	return Math.min(127, Math.max(0, e.pitch + lr(Math.round(r), Math.round(n))));
}
function pr(e, t, n) {
	if (!Array.isArray(e)) return null;
	let r = Math.min(t.length, 96), i = /* @__PURE__ */ new Set(), a = [];
	for (let t = 0; t < Math.min(e.length, 32); t++) {
		let n = sr(e[t], 36 + t, (e) => e < r && !i.has(e));
		if (n.layers.length !== 0) {
			for (let e of n.layers) i.add(e);
			a.push(n);
		}
	}
	if (a.length === 0) return null;
	let o = new Set(a.map((e) => e.note)), s = /* @__PURE__ */ new Set();
	for (let e of a) s.has(e.note) && (e.note = hr(e.note, o), o.add(e.note)), s.add(e.note);
	let c = [...i].sort((e, t) => e - t), l = new Map(c.map((e, t) => [e, t]));
	for (let e of a) e.layers = e.layers.map((e) => l.get(e));
	let u = cr(n);
	return {
		kit: u === null ? { pads: a } : {
			pads: a,
			home: u
		},
		layers: c.map((e) => t[e]),
		moved: l
	};
}
function mr(e, t) {
	let n = e.map((e) => e.layers.filter((e) => Number.isInteger(e) && e >= 0 && e < t)), r = /* @__PURE__ */ new Map(), i = Array.from({ length: t }, () => !1);
	e.forEach((e, t) => {
		if (n[t].length > 0 && !r.has(e.note) && r.set(e.note, t), e.choke) for (let e of n[t]) i[e] = !0;
	});
	let a = e.flatMap((e, t) => n[t].length > 0 ? [{
		pad: e,
		i: t
	}] : []), o = a.map((e) => e.pad);
	for (let e = 0; e < 128; e++) {
		if (r.has(e)) continue;
		let t = xr(o, e);
		t !== null && r.set(e, a[t].i);
	}
	return {
		padByNote: r,
		padLayers: n,
		chokes: e.map((t, n) => t.choke ? e.flatMap((e, r) => r !== n && e.choke === t.choke ? [r] : []) : []),
		chokeable: i
	};
}
function hr(e, t) {
	for (let n = 0; n < 128; n++) {
		if (e + n <= 127 && !t.has(e + n)) return e + n;
		if (e - n >= 0 && !t.has(e - n)) return e - n;
	}
	return e;
}
var gr = {
	35: "kick",
	36: "kick",
	37: "snare",
	38: "snare",
	39: "snare",
	40: "snare",
	41: "tom",
	42: "closed-hat",
	43: "tom",
	44: "closed-hat",
	45: "tom",
	46: "open-hat",
	47: "tom",
	48: "tom",
	49: "cymbal",
	50: "tom",
	51: "cymbal",
	52: "cymbal",
	53: "cymbal",
	55: "cymbal",
	57: "cymbal",
	59: "cymbal"
}, _r = 39;
function vr(e) {
	return gr[e] ?? "perc";
}
var yr = {
	27: "High Q",
	28: "Slap",
	29: "Scratch Push",
	30: "Scratch Pull",
	31: "Sticks",
	32: "Square Click",
	33: "Metronome Click",
	34: "Metronome Bell",
	35: "Kick 2",
	36: "Kick",
	37: "Side Stick",
	38: "Snare",
	39: "Clap",
	40: "Snare 2",
	41: "Floor Tom",
	42: "Closed Hat",
	43: "Low Tom",
	44: "Pedal Hat",
	45: "Mid Tom",
	46: "Open Hat",
	47: "Low-Mid Tom",
	48: "Hi-Mid Tom",
	49: "Crash",
	50: "High Tom",
	51: "Ride",
	52: "China",
	53: "Ride Bell",
	54: "Tambourine",
	55: "Splash",
	56: "Cowbell",
	57: "Crash 2",
	58: "Vibraslap",
	59: "Ride 2",
	60: "High Bongo",
	61: "Low Bongo",
	62: "Mute High Conga",
	63: "Open High Conga",
	64: "Low Conga",
	65: "High Timbale",
	66: "Low Timbale",
	67: "High Agogo",
	68: "Low Agogo",
	69: "Cabasa",
	70: "Maracas",
	71: "Short Whistle",
	72: "Long Whistle",
	73: "Short Guiro",
	74: "Long Guiro",
	75: "Claves",
	76: "High Wood Block",
	77: "Low Wood Block",
	78: "Mute Cuica",
	79: "Open Cuica",
	80: "Mute Triangle",
	81: "Open Triangle",
	82: "Shaker",
	83: "Jingle Bell",
	84: "Bell Tree",
	85: "Castanets",
	86: "Mute Surdo",
	87: "Open Surdo"
};
function br(e) {
	return yr[e] ?? `Pad ${e}`;
}
function xr(e, t) {
	if (e.length === 0) return null;
	let n = e.findIndex((e) => e.note === t);
	if (n >= 0) return n;
	let r = vr(t), i = (e) => e === _r ? "clap" : vr(e), a = (n, r = (e) => e) => {
		let i = null;
		return e.forEach((a, o) => {
			n(a) && (i === null || Math.abs(r(a.note) - r(t)) < Math.abs(r(e[i].note) - r(t))) && (i = o);
		}), i;
	}, o = a((e) => i(e.note) === i(t)) ?? a((e) => vr(e.note) === r);
	if (o !== null || e.some((e) => vr(e.note) === "kick")) return o ?? a(() => !0);
	let s = Zn(t), c = [s, ...rr[s]].find((t) => e.some((e) => Zn(e.note) === t));
	if (c) return a((e) => Zn(e.note) === c, nr);
	let l = (e) => Math.abs(Yn[er(e.note)] - Yn[er(t)]);
	return a((e) => l(e) === 0) ?? a((e) => l(e) === 1) ?? a(() => !0);
}
//#endregion
//#region src/engine/note-math.ts
var Sr = 440 * 2 ** (-9 / 12);
function Cr(e, t, n) {
	let r = e[t];
	return typeof r == "number" && Number.isFinite(r) ? r : n;
}
function wr(e, t, n, r) {
	return e > 0 && n > 0 && n !== r && t() > .05;
}
function Tr(e) {
	return 2 ** (Math.round(Cr(e, "transpose", 0)) / 12);
}
var Er = {
	track: 1,
	amount: 1
};
function Dr(e, t, n) {
	let r = Cr(e, "keyTrack", 0), i = Cr(e, "velocityToFilter", 0);
	return {
		track: r === 0 || !(t > 0) ? 1 : (t / Sr) ** r,
		amount: 1 - i + i * n
	};
}
function Or(e, t, n, r) {
	let i = t * 2 ** (Cr(e, "detune", 0) / 1200);
	e.tuning === "exact" && r > 0 && i > 0 && (i = r / (Math.max(1, Math.round(r / i)) - .5));
	let a = Cr(e, "ringTime", 0), o = Cr(e, "velocity", 0);
	return {
		hz: i,
		feedback: e.stringDecay === "ring" && a > 0 && i > 0 ? 10 ** (-3 / (i * a)) : null,
		level: 1 - o + o * n
	};
}
//#endregion
//#region src/engine/repeat.ts
var kr = .25, Ar = 1e-9, jr = (e) => e !== void 0 && [
	e.time,
	e.beat,
	e.bpm
].every(Number.isFinite) && e.bpm > 0;
function Mr(e, t) {
	let n = 0, r = [e], i = () => {
		let e = r.at(-1), n = t(e);
		r.push(n > e ? n : Infinity);
	};
	return {
		at(e) {
			if (e < n) return -Infinity;
			for (; r.length <= e - n && Number.isFinite(r.at(-1));) i();
			return r[e - n] ?? Infinity;
		},
		indexAt(e) {
			for (; r.at(-1) < e - Ar;) i();
			let t = r.findIndex((t) => t >= e - Ar);
			return t > 1024 ? (r.splice(0, t - 1), n += t - 1, n + 1) : n + t;
		}
	};
}
function Nr(e, t, n, r, i) {
	if (!e.sync || !jr(i)) {
		let t = 1 / ln(e, r);
		return {
			from: n + t,
			period: t
		};
	}
	let a = 1 / ln(e, i.bpm), o = qe(e.division) ?? 1, s = Math.max(t, n) + a * kr;
	if (i.next) {
		let e = (e) => i.next(e, o), n = e(t);
		for (Number.isNaN(n) && (n = Infinity); n < s;) {
			let t = e(n);
			n = t > n ? t : Infinity;
		}
		return {
			from: n,
			period: a,
			lines: Mr(n, e)
		};
	}
	let c = 60 / i.bpm, l = i.beat + (t - i.time) / c, u = t + ((Math.floor(l / o + 1e-9) + 1) * o - l) * c;
	return u < s && (u += Math.ceil((s - u) / a) * a), {
		from: u,
		period: a
	};
}
function Pr(e, t) {
	return e.lines ? e.lines.indexAt(t) : t <= e.from ? 0 : Math.ceil((t - e.from) / e.period - 1e-9);
}
var Fr = (e, t) => e.lines ? e.lines.at(t) : e.from + t * e.period, Ir = 1e-4, Lr = 256, Rr = 4096, zr = .004, Br = 1e-6;
function Vr() {
	let e = [];
	return {
		clear(t) {
			let n = t;
			for (; e.some((e) => Math.abs(e - n) < Br);) n += zr;
			return n;
		},
		add(t) {
			e.push(t);
		},
		prune(t) {
			e.length > 0 && (e = e.filter((e) => e >= t));
		}
	};
}
function Hr(e, t, n, r, i) {
	let a = Nr(t, n, n, r, i), o = 0, s = Infinity, c = [], l = -Infinity, u = (t) => {
		l = t - Ir, e.cut(l);
	}, d = (e, t = Infinity) => {
		let n = c.findIndex((t) => t >= e);
		n < 0 || (u(Math.min(c[n], t)), c.length = n);
	}, f = (t, n = Lr) => {
		e.now && (o = Math.max(o, Pr(a, e.now())));
		for (let r = 0; r < n; r++) {
			let n = Fr(a, o);
			if (n > t || n >= s) break;
			let r = e.clear ? e.clear(n) : n;
			if (r >= s) break;
			e.strike(r), c.push(r), o++;
		}
	};
	return {
		grid: i,
		write: f,
		takeBack(e, t = Infinity) {
			d(e, t), l > t - Ir && u(t);
		},
		reclock(e, t, r, l) {
			if (s !== Infinity) return;
			let u = Nr(e, n, c.filter((e) => e < r).at(-1) ?? n, t, i), p = Pr(u, r);
			d(r, Fr(u, p)), a = u, o = p, f(l);
		},
		prune(e) {
			let t = 0;
			for (; t + 1 < c.length && c[t + 1] < e;) t++;
			t > 0 && c.splice(0, t);
		},
		pendingAfter: (e) => c.some((t) => t > e),
		end(e) {
			s === Infinity && (d(e - Ar), s = e - Ar, f(Infinity, Rr));
		},
		ended: (e) => s <= e && l <= e
	};
}
//#endregion
//#region src/engine/tone-oscillators.ts
var Ur = "fatpulse";
function Wr(e, t) {
	let n = new e.FatOscillator({
		context: t,
		count: 1
	}), r = new e.Signal({
		context: t,
		units: "audioRange",
		value: .5
	}), i = (i) => {
		n._forEach((e) => e.dispose()), n._oscillators = [];
		for (let a = 0; a < i; a++) {
			let o = new e.PulseOscillator({
				context: t,
				volume: -6 - i * 1.1,
				phase: n._phase + a / i * 360,
				onstop: a === 0 ? () => n.onstop(n) : () => {}
			});
			n.frequency.connect(o.frequency), n.detune.connect(o.detune), o.detune.overridden = !1, r.connect(o.width), o.connect(n.output), n._oscillators[a] = o;
		}
		n.spread = n.spread, n.state === "started" && n._forEach((e) => e.start());
	};
	i(3), Object.defineProperties(n, {
		type: {
			configurable: !0,
			get: () => Ur,
			set: () => {}
		},
		baseType: {
			configurable: !0,
			get: () => "pulse",
			set: () => {}
		},
		count: {
			configurable: !0,
			get: () => n._oscillators.length,
			set: (e) => {
				Number.isFinite(e) && e >= 1 && Math.round(e) !== n._oscillators.length && i(Math.round(e));
			}
		},
		width: {
			configurable: !0,
			get: () => r
		}
	});
	let a = n.dispose.bind(n);
	return n.dispose = () => (r.dispose(), a()), n;
}
function Gr(e, t) {
	if (typeof e.OmniOscillator != "function" || !(t instanceof e.OmniOscillator)) return;
	let n = e.OmniOscillator.prototype, r = Object.getOwnPropertyDescriptor(n, "type"), i = Object.getOwnPropertyDescriptor(n, "width");
	if (!r?.get || !r.set || !i?.get) return;
	let a = t;
	Object.defineProperties(a, {
		type: {
			configurable: !0,
			get: () => r.get.call(a),
			set: (t) => {
				if (t !== Ur) return r.set.call(a, t);
				if (a._sourceType === Ur) return;
				a._sourceType = Ur;
				let n = a.now(), i = a._oscillator;
				i && (i.stop(n), a.context.setTimeout(() => i.dispose(), a.blockTime));
				let o = Wr(e, a.context);
				a._oscillator = o, a.frequency.connect(o.frequency), a.detune.connect(o.detune), o.connect(a.output), o.onstop = () => a.onstop(a), a.state === "started" && o.start(n);
			}
		},
		width: {
			configurable: !0,
			get: () => a._sourceType === Ur ? a._oscillator?.width : i.get.call(a)
		}
	});
}
var Kr = {
	Synth: { "": "envelope" },
	AMSynth: { "": "envelope" },
	FMSynth: { "": "envelope" },
	MonoSynth: { "": "filter" },
	DuoSynth: {
		"voice0.": "voice0.filter",
		"voice1.": "voice1.filter"
	}
};
function qr(e, t) {
	let n = e;
	for (let e of t.split(".")) {
		if (n === null || typeof n != "object" && typeof n != "function" || !(e in n)) return;
		n = n[e];
	}
	return n;
}
function Jr(e) {
	let t = e;
	for (let e = Yr(t); e; e = Yr(t)) t = e;
	return t;
}
var Yr = (e) => {
	let t = typeof e == "object" && e && "input" in e ? e.input : null;
	return typeof t == "object" && t ? t : null;
};
function Xr(e, t, n, r) {
	let i = Kr[n], a = e.getContext(), o = [];
	for (let e of r) {
		let n = qr(t, `${e}oscillator`), r = i?.[e] ? Jr(qr(t, i[e])) : void 0;
		if (!n || !r) continue;
		let s = a.createIIRFilter([1, -1], [1, -Ae(a.sampleRate)]);
		n.disconnect(), n.connect(s), s.connect(r), o.push(s);
	}
	return o.length ? () => o.forEach((e) => e.disconnect()) : null;
}
function Zr(e, t) {
	let n = qr(t, "filterEnvelope"), r = qr(t, "filter.frequency");
	if (!n || !r || typeof e.Multiply != "function") return null;
	let i = new e.Multiply(1);
	return n.disconnect(), n.connect(i), i.connect(r), t.cutoffScale = i, () => i.dispose();
}
function Qr(e) {
	return 440 * 2 ** ((e - 69) / 12);
}
function $r(e) {
	return typeof e == "number" && Number.isFinite(e) ? Math.min(16, Math.max(1, Math.round(e))) : 1;
}
function ei(e) {
	return typeof e == "number" && Number.isFinite(e) ? Math.min(6, Math.max(-60, e)) : 0;
}
var ti = (e) => typeof e == "object" && !!e && typeof e.setValueAtTime == "function";
function ni(e) {
	let t = e?._scale, n = t?._add?.addend, r = t?._mult?.factor;
	return ti(n) && ti(r) ? [n, r] : null;
}
var ri = {
	MonoSynth: [{
		path: "filterEnvelope",
		base: "filterEnvelope.baseFrequency",
		octaves: "filterEnvelope.octaves"
	}],
	DuoSynth: [{
		path: "voice0.filterEnvelope",
		base: "voice0.filterEnvelope.baseFrequency",
		octaves: 3
	}, {
		path: "voice1.filterEnvelope",
		base: "voice1.filterEnvelope.baseFrequency",
		octaves: 3
	}]
}, ii = (e, t, n) => {
	let r = e[t];
	return typeof r == "number" && Number.isFinite(r) ? r : n;
};
function ai(e, t) {
	let n = t.filter((e) => e !== null);
	if (!n.length) return;
	let r = e.dispose.bind(e);
	e.dispose = () => {
		let e = r();
		for (let e of n) e();
		return e;
	};
}
function oi(e, t) {
	try {
		e.set(t);
	} catch (t) {
		throw e.dispose(), t;
	}
}
var si = [
	"envelope._sig",
	"filterEnvelope._sig",
	"modulationEnvelope._sig",
	"voice0.envelope._sig",
	"voice0.filterEnvelope._sig",
	"voice1.envelope._sig",
	"voice1.filterEnvelope._sig",
	"frequency"
];
function ci(e, t, n = si) {
	for (let r of n) {
		let n = ji(e, r);
		typeof n?.cancelAndHoldAtTime == "function" && n.cancelAndHoldAtTime(t);
	}
}
var li = [
	"oscillator",
	"_carrier.oscillator",
	"_modulator.oscillator",
	"voice0.oscillator",
	"voice1.oscillator",
	"_oscillators"
];
function ui(e, t) {
	for (let n of li) {
		let r = ji(e, n);
		for (let e of Array.isArray(r) ? r : [r]) {
			let n = e?._state;
			if (typeof e?.start != "function" || !n || n.getValueAtTime(t) !== "started") continue;
			let r = n.getNextState("stopped", t);
			r && r.time - t > 1e-5 && e.start((t + r.time) / 2);
		}
	}
}
function di(e) {
	if (typeof e.setNote != "function") return;
	let t = e.setNote.bind(e), n = 0;
	e.setNote = (r, i) => {
		let a = n;
		return n = r, wr(e.portamento, () => e.getLevelAtTime(e.toSeconds(i)), a, r) ? (e.frequency.exponentialRampTo(r, e.portamento, e.toSeconds(i)), e) : t(r, i);
	};
}
var fi = 20 * Math.log10(1 / .84819);
function pi(e) {
	let t = ji(e, "_oscillators");
	if (Array.isArray(t)) for (let e of t) for (let t of ["_carrier.volume", "_modulator.volume"]) {
		let n = ji(e, t);
		n && (n.value = fi);
	}
}
function mi(e, t) {
	let n = ji(e, "_freqMultipliers"), r = Array.isArray(n) ? ji(n[2], "factor") : void 0;
	r && (r.value = t);
}
var hi = zr, gi = .015, _i = .05, vi = .25, yi = .1, bi = 30;
function xi(e, t, { type: n, frequency: r, Q: i }) {
	let a = new e.Filter({
		type: n,
		frequency: r,
		Q: i,
		rolloff: -12
	});
	return t.connect(a), {
		set: (e) => t.set(e),
		connect: (e) => a.connect(e),
		dispose() {
			t.dispose(), a.dispose();
		}
	};
}
function Si(e, t, n, r, i = []) {
	let a = e.getContext?.(), o = a?._lookAhead;
	a && o && (a._lookAhead = 0);
	try {
		return Ci(e, t, n, r, i);
	} finally {
		a && o && (a._lookAhead = o);
	}
}
function Ci(e, t, n, r, i) {
	let a = -Infinity, o = (t) => (a = Math.max(t ?? e.immediate(), a + hi), a), s = (t) => Math.max(t ?? e.immediate(), a);
	if (t === "FormantVoice") {
		let t = new Ln(e, n);
		return {
			attack: (e, n, r, i) => t.sing(e, o(n), r, i),
			restrike: (e, n, r, i) => t.sing(e, n, r, i),
			cut: (e) => t.cut(e),
			release: (e) => t.release(s(e)),
			startsAfter: (e) => a > e,
			attackedAt: () => a,
			node: t
		};
	}
	if (t === "NoiseSynth") {
		let t = new e.NoiseSynth();
		oi(t, n);
		let i = H(r());
		return {
			attack(e, n, r, i, a) {
				if (!a) return void t.triggerAttack(o(n), r);
				let s = o(n);
				t.envelope.triggerAttack(s, r), t.noise.start(s);
			},
			restrike: (e, n, r) => void t.envelope.triggerAttack(n, r),
			cut: (e) => ci(t, e),
			release: (e) => void t.triggerRelease(s(e)),
			startsAfter: (e) => a > e,
			attackedAt: () => a,
			node: i ? xi(e, t, i) : t
		};
	}
	let c = e[t], l = new c();
	if (Gr(e, ji(l, "oscillator")), oi(l, n), ai(l, [i.length ? Xr(e, l, t, i) : null, t === "MonoSynth" ? Zr(e, l) : null]), t === "MembraneSynth" && di(l), t === "MetalSynth") {
		pi(l);
		let e = ue(r());
		e !== null && mi(l, e);
	}
	let u = {
		attackTime: o,
		releaseTime: s,
		lastAttack: () => a,
		immediate: () => e.immediate()
	};
	if (t === "PluckSynth") return Ti(l, u, r);
	let d = ri[t];
	return d ? Ei(l, d, u, r) : {
		attack: (e, t, n) => void l.triggerAttack(e, o(t), n),
		restrike(e, t, n) {
			l.triggerAttack(e, t, n), ui(l, t);
		},
		cut: (e) => ci(l, e),
		release: (e) => void l.triggerRelease(s(e)),
		startsAfter: (e) => a > e,
		attackedAt: () => a,
		node: l
	};
}
var wi = [
	"_lfcf.delayTime",
	"_lfcf.resonance",
	"volume"
];
function Ti(e, t, n) {
	let r = e, i = !1, a = [], o = null, s = ji(e, "_noise");
	if (typeof s?.start == "function") {
		let e = s.start.bind(s);
		s.start = (t) => {
			let n = e(t);
			return o = s._source ?? null, n;
		};
	}
	let c = (s, c, l) => {
		let u = n(), d = Or(u, s, l, r.context?.sampleRate ?? 0);
		if (r.resonance = d.feedback ?? ii(u, "resonance", .7), (d.level !== 1 || i) && ti(r.volume) && (r.volume.setValueAtTime(20 * Math.log10(d.level), c), i = d.level !== 1), o = null, e.triggerAttack(d.hz, c, l), !o) return;
		let f = t.immediate();
		for (let e = a.length - 1; e >= 0; e--) a[e].end <= f && a.splice(e, 1);
		a.push({
			source: o,
			end: c + (r.attackNoise ?? 1) / d.hz
		});
	};
	return {
		attack: (e, n, r) => c(e, t.attackTime(n), r),
		restrike: (e, t, n) => c(e, t, n),
		cut(t) {
			ci(e, t, wi);
			for (let e of a) e.end > t && e.source.stop(t);
			a.length = 0;
		},
		release: (n) => void e.triggerRelease(t.releaseTime(n)),
		startsAfter: (e) => t.lastAttack() > e,
		attackedAt: t.lastAttack,
		node: e
	};
}
function Ei(e, t, n, r) {
	let i = Er, a = !1, o = (n) => {
		let a = r();
		for (let r of t) {
			let t = ni(ji(e, r.path));
			if (!t) continue;
			let o = ii(a, r.base, 200) * i.track, s = (typeof r.octaves == "number" ? r.octaves : ii(a, r.octaves, 3)) * i.amount;
			t[0].setValueAtTime(o, n), t[1].setValueAtTime(o * 2 ** s - o, n);
		}
	};
	return {
		attack(t, s, c) {
			let l = n.attackTime(s);
			i = Dr(r(), t, c);
			let u = i.track === 1 && i.amount === 1;
			(!u || a) && o(l), a = !u, e.triggerAttack(t, l, c);
		},
		restrike(t, n, r) {
			e.triggerAttack(t, n, r), ui(e, n);
		},
		cut: (t) => ci(e, t),
		release: (t) => void e.triggerRelease(n.releaseTime(t)),
		startsAfter: (e) => n.lastAttack() > e,
		attackedAt: n.lastAttack,
		reshapeFilter() {
			a && o(Math.max(n.immediate(), n.lastAttack()));
		},
		node: e
	};
}
var Di = {
	filter: "Filter",
	distortion: "Distortion",
	bitcrusher: "BitCrusher",
	chorus: "Chorus",
	phaser: "Phaser",
	tremolo: "Tremolo",
	eq: "EQ3",
	compressor: "Compressor"
};
function Oi(e, t) {
	let { sync: n, division: r, ...i } = e, a = Vt({ params: e }, t);
	return a === null ? i : {
		...i,
		frequency: a
	};
}
var ki = (e, t) => Vt(e, t) ?? e.params.frequency;
function Ai(e, t, n, r) {
	if (t === "delay") return Kn(e, n, r);
	if (t === "reverb") return qn(e, n);
	let i = e[Di[t]], a = new i(Oi(n, r));
	if ((t === "chorus" || t === "tremolo") && a.start?.(), t === "compressor") {
		let t = zn(e, a), n = a.dispose.bind(a);
		a.dispose = () => (t(), n());
	}
	return a;
}
function ji(e, t) {
	let n = e;
	for (let e of t.split(".")) {
		if (n === null || typeof n != "object" && typeof n != "function" || !(e in n)) return;
		n = n[e];
	}
	return n;
}
function Mi(e) {
	return typeof e == "object" && !!e && typeof e.setValueAtTime == "function" && typeof e.cancelScheduledValues == "function";
}
var Ni = .005;
function Pi(n, r, i, a = {}) {
	let o = new n.Gain(1), s = i ?? n.getDestination();
	o.connect(s);
	let c = !1, l = a.bpm !== void 0 && Number.isFinite(a.bpm) && a.bpm > 0 ? a.bpm : 120, u = 0, d = [], f = /* @__PURE__ */ new Map(), p = () => {
		let e = /* @__PURE__ */ new Set();
		for (let t of f.values()) for (let n of t.patch.connections) e.add(n.target);
		return e;
	}, m = (e, t = p()) => {
		let n = E.indexOf(e);
		return Oe(e.voiceType, e.params, (e) => t.has(fn(n, e)));
	}, h = (e, t) => {
		let n = t.lastIndexOf("oscillator.type");
		return n >= 0 && n + 15 === t.length && p().has(fn(e, `${t.slice(0, n)}oscillator.width`));
	}, g = (e) => {
		let t = Ve(e.voiceType, e.params), r = m(e);
		e.voices = [];
		for (let i = 0; i < e.polyphony; i++) {
			let i = Si(n, e.voiceType, t, () => e.params, r);
			i.node.connect(e.choke ?? e.volume), e.voices.push(i);
		}
		e.trains = e.voices.map(() => null), e.alloc.reset(e.polyphony), v(e);
	}, _ = (e, t) => {
		let n = Te(e.voiceType, "detune"), r = n ? ji(t.node, n) : void 0;
		return Mi(r) ? r : null;
	}, v = (e) => {
		let t = e.bus;
		if (t) {
			t.disconnect();
			for (let n of e.voices) {
				let r = _(e, n);
				r && t.connect(r);
			}
		}
	}, y = (e) => {
		if (e.bus) return e.bus;
		e.bus = new n.Gain(1), v(e);
		for (let t of b.values()) t.connect(e.bus);
		return e.bus;
	}, b = /* @__PURE__ */ new Map(), x = (e) => {
		for (let t of e.voices) t.node.dispose();
		e.voices = [];
	}, S = ir(r) ? r.kit.pads : null, C = dr(r), w = ar(r), T = S ? mr(S, w.length) : null, E = [], D = un(r.repeat), O = null, k = () => n.getContext(), A = () => typeof k().setTimeout == "function", j = (e) => Math.max(e, n.immediate()) + (A() ? vi : bi), M = () => {
		if (O = null, c) return;
		let e = n.immediate(), t = !1;
		for (let n of E) n.trains.forEach((r, i) => {
			if (r) {
				if (r.ended(e)) {
					n.trains[i] = null;
					return;
				}
				t = !0, r.prune(e), r.write(j(e));
			}
		});
		t && N();
	}, N = () => {
		O === null && A() && (O = k().setTimeout(M, yi));
	}, P = () => {
		O !== null && k().clearTimeout?.(O), O = null;
	}, F = (e, t, n, r = Infinity) => {
		let i = e.trains[t];
		i && (e.trains[t] = null, i.takeBack(n, r));
	}, I = /* @__PURE__ */ new WeakMap(), L = (e) => {
		let t = I.get(e);
		return t || I.set(e, t = Vr()), t;
	}, R = (e, t, r, i, a, o) => {
		let s = e.voices[t];
		if (!D?.on || !s) return;
		let c = s.attackedAt();
		ui(s.node, c);
		let u = L(s), d = Hr({
			now: () => n.immediate(),
			clear: (e) => u.clear(e),
			strike: (e) => {
				u.add(e), s.restrike(r, e, i, a);
			},
			cut: (e) => s.cut(e)
		}, D, c, l, o);
		e.trains[t] = d, d.write(j(c)), N();
	}, z = () => n.immediate() + gi, ee = (e, t, r, i, a, o, s) => {
		let c = e.voices[t];
		if (!c) return i ?? z();
		let l = L(c), u = n.immediate();
		l.prune(u);
		let d = l.clear(Math.max(i ?? z(), c.attackedAt() + hi));
		return l.add(d), F(e, t, d, d), c.attack(r, d, a, o, D?.on === !0), ce(e, t), R(e, t, r, a, o, s), d;
	}, B = (e, t, r) => {
		let i = e.voices[t];
		i && (e.trains[t]?.end(Math.max(r ?? n.immediate(), i.attackedAt())), i.release(r));
	}, te = (e) => {
		let t = n.immediate();
		for (let n of E) for (let r of n.trains) r && e(r) && (D?.on ? r.reclock(D, l, t, j(t)) : r.end(t));
	}, ne = (e, t, r, i, a) => {
		let o = n.immediate(), s = e.chokesAhead.filter((e) => e.at >= i && e.asked > a).sort((e, t) => e.at - t.at || e.asked - t.asked);
		e.chokesAhead = e.chokesAhead.filter((e) => e.at < i && e.at > o);
		for (let n of [{
			at: i,
			asked: a,
			open: r
		}, ...s]) t.cancelScheduledValues(n.at), n.open ? t.setValueAtTime(1, n.at) : t.setTargetAtTime(0, n.at, Ni), e.chokesAhead.push(n);
	}, re = (e, t, n) => {
		for (let r of e.alloc.heldNotes()) {
			let i = e.alloc.voiceOf(r);
			(e.askedAt[i] ?? -Infinity) > n || (e.alloc.noteOff(r), B(e, i, t));
		}
		e.choke && ne(e, e.choke.gain, !1, t, n);
	}, ie = (e) => typeof e == "number" && Number.isFinite(e) ? e : void 0, ae = (e, t, n, r) => {
		let i = e.notes++;
		return {
			midi: t,
			index: ie(n?.ordinal) ?? i,
			attack: r,
			key: ie(n?.key),
			syllable: typeof n?.syllable == "string" ? n.syllable : void 0
		};
	}, oe = t(), se = (e, t) => ie(e?.attackOrdinal) ?? oe.next(t), ce = (e, t) => {
		let n = e.staged?.gates[t]?.gain, r = e.voices[t]?.attackedAt();
		if (!n || r === void 0 || !Number.isFinite(r)) return;
		let { delay: i = 0, fade: a = 0 } = e.staged.live.patch;
		n.cancelAndHoldAtTime(r), n.setValueAtTime(0, r), a > 0 ? (n.setValueAtTime(0, r + i), n.linearRampToValueAtTime(1, r + i + a)) : n.setValueAtTime(1, r + i);
	}, le = (e) => {
		let t = E[e];
		if (t.voices.length) return !1;
		if (Se(`layer:${e}:`), g(t), U(`layer:${e}:`), t.bus) for (let e of b.values()) e.connect(t.bus);
		else b.size && t.voices.some((e) => _(t, e)) && y(t);
		return !0;
	}, ue = /* @__PURE__ */ new Map(), de = (e, t, r) => {
		let i = !1;
		for (let t of T.padLayers[e]) le(t) && (i = !0);
		let a = (performance.now() - r.wall) / 1e3, o = Math.max(n.immediate(), r.audio + a) + gi;
		return i ? t === void 0 ? o + _i : Math.max(t, o + a) : t ?? o;
	}, fe = (e, t, n, r, i, a) => {
		let { padLayers: o, chokes: s } = T, c = fr(S[e], C, a?.tonic), l = de(e, r, i), u = r ?? i.audio + .015;
		for (let t of s[e]) for (let e of o[t]) re(E[e], l, u);
		let d = se(a, l), f = !1, p = l;
		for (let r of o[e]) {
			let e = E[r];
			e.choke && ne(e, e.choke.gain, !0, l, u);
			let { voice: i, stolen: o } = e.alloc.noteOn(t);
			e.askedAt[i] = u, o !== null && (f = !0), p = Math.max(p, ee(e, i, Qr(c) * Tr(e.params), l, n, ae(e, c, a, d), a?.grid));
		}
		let m = p - u;
		return m > 0 ? ue.set(t, m) : ue.delete(t), f;
	}, pe = () => ({
		layers: E.map((e) => ({
			voiceType: e.voiceType,
			polyphony: e.polyphony,
			volume: e.db,
			params: e.params
		})),
		effects: Ht(d.map((e) => ({
			id: e.id,
			type: e.type,
			bypass: e.bypass,
			params: e.params
		})), l)
	}), me = (e) => {
		let t = mn(e);
		if (!t) return [];
		if (t.kind === "layer") {
			let e = E[t.layer];
			if (!e) return [];
			if (t.path === "volume") return Mi(e.volume.volume) ? [e.volume.volume] : [];
			let n = Te(e.voiceType, t.path);
			return n ? e.voices.map((e) => ji(e.node, n)).filter(Mi) : [];
		}
		let n = d.find((e) => e.id === t.effectId);
		if (!n?.node || !Bt(n.type, t.path)?.modulatable) return [];
		let r = ji(n.node, t.path);
		return Mi(r) ? [r] : [];
	}, V = (e, t, n = pe()) => {
		if (e.pitch !== null) {
			let n = t.patch.depth * e.depth * e.pitch;
			e.lfo.min = -n, e.lfo.max = n;
			return;
		}
		let r = hn(n, e.target), i = gn(n, e.target);
		if (!r || i === null) return;
		let [a, o] = yn(r, i, t.patch.depth * e.depth), s = he(e.target) && i !== 0 ? i : 1;
		e.lfo.min = a / s, e.lfo.max = o / s;
	}, he = (e) => {
		let t = mn(e), n = t?.kind === "layer" ? E[t.layer] : void 0;
		return !!n && Ee(n.voiceType, t.path);
	}, ge = (e, t) => {
		if (e.pitch !== null) {
			_e(e, t), V(e, t);
			return;
		}
		for (let t of me(e.target)) try {
			e.lfo.connect(t), t.overridden = !0, t.cancelScheduledValues(0), t.setValueAtTime(0, 0), e.params.push(t);
		} catch {}
		V(e, t);
	}, _e = (e, t) => {
		let n = mn(e.target), r = n?.kind === "layer" ? E[n.layer] : void 0;
		if (r) try {
			if (!vn(t.patch)) {
				let t = y(r);
				e.lfo.connect(t), e.sums.push(t);
				return;
			}
			r.staged = {
				link: e,
				live: t,
				gates: r.voices.map((t) => ve(e, r, t))
			};
		} catch {}
	}, ve = (e, t, r) => {
		let i = new n.Gain(0), a = _(t, r);
		return a && i.connect(a), e.lfo.connect(i), e.sums.push(i), i;
	}, ye = (e, t) => {
		let n = e.staged, r = e.voices[t];
		if (!n || !r) return;
		let { link: i, gates: a } = n, o = a[t];
		if (o) {
			i.sums = i.sums.filter((e) => e !== o);
			try {
				i.lfo.disconnect(o);
			} catch {}
			o.dispose();
		}
		try {
			a[t] = ve(i, e, r);
		} catch {}
	}, H = (e) => {
		for (let t of e.params) try {
			e.lfo.disconnect(t);
		} catch {}
		e.params = [];
		for (let t of e.sums) try {
			e.lfo.disconnect(t);
		} catch {}
		e.sums = [];
		for (let t of E) if (t.staged?.link === e) {
			for (let e of t.staged.gates) e.dispose();
			t.staged = null;
		}
	}, be = (e) => {
		let t = e.params;
		H(e);
		let r = he(e.target) ? 1 : gn(pe(), e.target), i = n.immediate();
		for (let e of t) try {
			e.overridden = !1, e.cancelScheduledValues(i), r !== null && e.setValueAtTime(r, i);
		} catch {}
	}, xe = (e) => {
		let t = [];
		for (let n of f.values()) for (let r of n.links) r.target.startsWith(e) && t.push([r, n]);
		return t;
	}, Se = (e) => {
		for (let [t] of xe(e)) H(t);
	}, U = (e) => {
		for (let [t, n] of xe(e)) t.params.length === 0 && t.sums.length === 0 && ge(t, n);
	}, Ce = (e) => {
		let t = null;
		for (let n of f.values()) for (let r of n.links) r.target === e && (t ??= pe(), V(r, n, t));
	}, we = (e) => {
		let t = E[e];
		(!S || t.voices.length) && (Se(`layer:${e}:`), x(t), g(t), U(`layer:${e}:`));
	}, De = () => {
		o.disconnect();
		for (let e of d) e.node?.disconnect();
		let e = o;
		for (let t of d) t.node && !t.bypass && (e.connect(t.node), e = t.node);
		e.connect(s);
	}, ke = (e) => {
		try {
			e.node = Ai(n, e.type, e.params, l);
		} catch {
			e.node = null;
		}
	}, Ae = (e) => {
		Se(`fx:${e.id}:`);
		try {
			e.node?.disconnect(), e.node?.dispose();
		} catch {}
		e.node = null;
	}, je = (e, t) => {
		let n = {}, r = ki(e, l), i = !1;
		for (let r of zt(e.type)) {
			let a = Fe(r, t[r.path]) ?? r.default;
			a !== e.params[r.path] && (e.params[r.path] = a, n[r.path] = a, r.rebuild && (i = !0));
		}
		let a = Object.keys(n);
		if (a.length === 0) return !1;
		let o = Oi(n, l), s = ki(e, l);
		if (s !== r && s !== void 0 ? (o.frequency = s, a.includes("frequency") || a.push("frequency")) : delete o.frequency, !i && e.node) try {
			Jn(e.node) ? e.node.apply(e.params, l) : e.node.set(o);
		} catch {
			i = !0;
		}
		if (i || !e.node) return Ae(e), ke(e), U(`fx:${e.id}:`), !0;
		for (let t of a) Ce(`fx:${e.id}:${t}`);
		return !1;
	}, Me = (e) => {
		for (let t of f.values()) if (t.links.some((t) => t.target.startsWith(e))) {
			for (let n of t.links) if (n.target.startsWith(e)) {
				H(n);
				try {
					n.lfo.dispose();
				} catch {}
			}
			t.links = t.links.filter((t) => !t.target.startsWith(e)), t.patch = {
				...t.patch,
				connections: t.patch.connections.filter((t) => !t.target.startsWith(e))
			};
		}
	}, Pe = (e) => {
		let t = new Map(d.map((e) => [e.id, e])), n = [], r = [], i = !1;
		for (let a of e.slice(0, 24)) {
			if (n.length >= 6) break;
			let e = t.get(a?.id);
			if (e && e.type === a.type) {
				t.delete(e.id);
				let r = e.bypass && a.bypass !== !0;
				e.bypass !== (a.bypass === !0) && (e.bypass = a.bypass === !0, i = !0);
				let o = a.params ? je(e, a.params) : !1;
				o && (i = !0), r && !o && (Ae(e), ke(e), U(`fx:${e.id}:`)), n.push(e);
				continue;
			}
			let o = Sn(a);
			if (!o || n.some((e) => e.id === o.id)) continue;
			let s = {
				...o,
				params: { ...o.params },
				node: null
			};
			ke(s), n.push(s), r.push(s), i = !0;
		}
		for (let e of t.values()) Ae(e), Me(`fx:${e.id}:`), i = !0;
		!i && n.some((e, t) => d[t] !== e) && (i = !0), d = n, i && De();
		for (let e of r) U(`fx:${e.id}:`);
	}, Le = (e, t) => {
		for (let n of e.links) {
			t(n.target) ? be(n) : H(n);
			try {
				n.lfo.dispose();
			} catch {}
		}
		e.links = [];
	}, Re = (e) => {
		let t = n.immediate(), r = sn(e.patch, l);
		for (let i of e.patch.connections) {
			let a;
			try {
				a = new n.LFO({
					frequency: r,
					type: e.patch.shape,
					min: 0,
					max: 0
				});
			} catch {
				continue;
			}
			let o = {
				target: i.target,
				depth: i.depth,
				lfo: a,
				params: [],
				pitch: _n(pe(), i.target),
				sums: []
			};
			e.links.push(o), ge(o, e), a.start(t);
		}
	}, ze = (e, t, n) => (vn(t) === vn(n) || !e.links.some((e) => e.pitch !== null)) && t.connections.length === n.connections.length && t.connections.every((e, t) => e.target === n.connections[t].target), Be = (e) => {
		let t = E.map((e) => JSON.stringify(m(e))), n = Tn(e, pe()), r = new Set(n.map((e) => e.id));
		for (let [e, t] of f) r.has(e) || (Le(t, () => !0), f.delete(e));
		let i = [], a = [];
		for (let e of n) {
			let t = e.connections, n = f.get(e.id);
			if (!n) {
				let t = {
					patch: e,
					links: []
				};
				f.set(e.id, t), i.push(t);
				continue;
			}
			let r = n.patch;
			if (n.patch = e, !ze(n, r, e) || n.links.length !== t.length) {
				let e = new Set(t.map((e) => e.target));
				Le(n, (t) => !e.has(t)), i.push(n);
				continue;
			}
			a.push([n, r]);
		}
		for (let e of i) Re(e);
		for (let [e, t] of a) {
			let n = e.patch, r = n.connections, i = sn(n, l), a = sn(t, l) !== i;
			for (let o of e.links) t.shape !== n.shape && (o.lfo.type = n.shape), a && (o.lfo.frequency.value = i), o.depth = r.find((e) => e.target === o.target)?.depth ?? o.depth;
			if (t.depth !== n.depth || t.connections !== r) {
				let t = pe();
				for (let n of e.links) V(n, e, t);
			}
		}
		let o = p();
		E.forEach((e, n) => {
			JSON.stringify(m(e, o)) !== t[n] && we(n);
		});
	}, Ue = () => {
		P();
		for (let e of f.values()) Le(e, () => !1);
		f.clear();
		for (let e of b.values()) e.dispose();
		b.clear();
		for (let e of E) e.bus?.dispose(), x(e), e.choke?.dispose(), e.volume.dispose();
		for (let e of d) Ae(e);
		d = [], o.dispose();
	};
	try {
		w.forEach((t, r) => {
			let i = $r(t.polyphony), a = ei(t.volume), s = {
				voiceType: t.voiceType,
				params: Ie(t.voiceType, t.params),
				polyphony: i,
				db: a,
				volume: new n.Volume(a),
				choke: T?.chokeable[r] ? new n.Gain(1) : null,
				chokesAhead: [],
				askedAt: [],
				voices: [],
				trains: [],
				alloc: new e(i),
				notes: 0,
				bus: null,
				staged: null
			};
			E.push(s), s.choke?.connect(s.volume), s.volume.connect(o), S || g(s);
		}), r.effects?.length && Pe(r.effects), r.lfos?.length && Be(r.lfos);
	} catch (e) {
		throw Ue(), e;
	}
	let We = (e) => {
		c || e();
	}, W = null, Ge = (e) => {
		if (W) return void W.push(e);
		let t = W = [e];
		setTimeout(() => {
			if (W === t) {
				W = null;
				for (let e of t) e();
			}
		}, 0);
	}, Ke = {
		noteOn(e, t = 1, r, i) {
			if (c || !Number.isFinite(e)) return;
			let a = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 1;
			if (T) {
				let t = T.padByNote.get(e);
				if (t === void 0) return;
				let o = {
					audio: n.immediate(),
					wall: performance.now()
				}, s = () => {
					fe(t, e, a, r, o, i) && u++;
				};
				r === void 0 ? Ge(s) : s();
				return;
			}
			let o = Qr(e), s = se(i, r ?? z()), l = !1;
			for (let t of E) {
				let { voice: n, stolen: c } = t.alloc.noteOn(e);
				c !== null && (l = !0), ee(t, n, o * Tr(t.params), r, a, ae(t, e, i, s), i?.grid);
			}
			l && u++;
		},
		noteOff(e, t) {
			if (c) return;
			if (W) return void Ge(() => Ke.noteOff(e, t));
			let n = (t ?? z()) + (ue.get(e) ?? 0);
			ue.delete(e);
			for (let t of E) {
				let r = t.alloc.noteOff(e);
				r !== null && B(t, r, n);
			}
		},
		releaseAll() {
			if (c) return;
			W = null, ue.clear();
			let e = n.immediate();
			oe.reset(), P(), E.forEach((t, r) => {
				t.chokesAhead = [], t.askedAt = [], t.alloc.releaseAll(), t.notes = 0;
				let i = null, a = null, o = !1, s = t.staged?.link, c = t.trains.map((t) => t?.pendingAfter(e) === !0), l = t.trains.slice();
				t.trains.fill(null), t.voices.forEach((u, d) => {
					if (!u.startsAfter(e) && !c[d]) return l[d]?.takeBack(e, e), u.release(void 0);
					try {
						i ??= Ve(t.voiceType, t.params), a ??= m(t);
						let e = Si(n, t.voiceType, i, () => t.params, a);
						if (e.node.connect(t.choke ?? t.volume), !o) for (let [e] of xe(`layer:${r}:`)) e !== s && H(e);
						o = !0, u.node.dispose(), t.voices[d] = e, ye(t, d);
					} catch {
						u.release(void 0);
					}
				}), o && (v(t), U(`layer:${r}:`));
			});
		},
		setParams(e, t) {
			let n = E[e];
			if (c || !n) return;
			let r = [], i = !1;
			for (let a of t) {
				let t = Ne(n.voiceType, a[0]), o = t && (t.rebuild || h(e, a[0])) ? Fe(t, a[1]) : void 0;
				if (o === void 0) {
					r.push(a);
					continue;
				}
				n.params[a[0]] = o, i = !0;
			}
			i && we(e);
			for (let [t, n] of r) this.setParam(e, t, n);
		},
		setParam(e, t, n) {
			let r = E[e];
			if (c || !r) return;
			let i = Ne(r.voiceType, t), a = i ? Fe(i, n) : void 0;
			if (!i || a === void 0) return;
			if (r.params[t] = a, i.rebuild || h(e, t)) {
				we(e);
				return;
			}
			let o = He(r.voiceType, r.params, t);
			if (Object.keys(o).length > 0) try {
				for (let e of r.voices) e.node.set(o), e.reshapeFilter?.();
			} catch {
				we(e);
			}
			Ce(`layer:${e}:${t}`);
		},
		setLayerVolume(e, t) {
			let n = E[e];
			!c && n && Number.isFinite(t) && (n.db = ei(t), n.volume.volume.value = n.db, Ce(`layer:${e}:volume`));
		},
		setEffects: (e) => We(() => Pe(Array.isArray(e) ? e : [])),
		setLfos: (e) => We(() => Be(Array.isArray(e) ? e : [])),
		setTempo(e) {
			if (!(c || !Number.isFinite(e) || e <= 0 || e === l)) {
				l = e;
				for (let e of f.values()) {
					if (!e.patch.sync) continue;
					let t = sn(e.patch, l);
					for (let n of e.links) n.lfo.frequency.value = t;
				}
				for (let e of d) {
					if (Jn(e.node) && e.params.sync === "on") try {
						e.node.apply(e.params, l);
					} catch {}
					let t = Vt(e, l);
					if (t !== null && e.node && !Jn(e.node)) {
						try {
							e.node.set({ frequency: t });
						} catch {}
						Ce(pn(e.id, "frequency"));
					}
				}
				D?.on && D.sync && te((e) => !e.grid);
			}
		},
		setRepeat(e) {
			c || (D = un(e), te(() => !0));
		},
		bendPitch(e, t, r, i = "game", a) {
			if (c || e.length === 0 || !Number.isFinite(r)) return;
			let o = Number.isFinite(t) ? Math.max(0, t) : 0, s = a !== void 0 && Number.isFinite(a) ? a : null, l = b.get(i);
			try {
				if (!l) {
					let e = E.filter((e) => e.voices.some((t) => _(e, t))).map(y);
					l = new n.Signal(0), b.set(i, l);
					for (let t of e) l.connect(t);
				}
				l.cancelAndHoldAtTime(r), l.setValueAtTime(o > 0 ? s ?? 0 : e[e.length - 1], r), o > 0 && e.forEach((t, n) => l.linearRampToValueAtTime(t, r + o * (n + 1) / e.length));
			} catch {}
		},
		voiceStats() {
			let e = 0;
			for (let t of E) e += t.alloc.heldCount;
			return {
				active: e,
				steals: u
			};
		},
		dispose() {
			c || (c = !0, W = null, Ue());
		}
	};
	return Ke;
}
//#endregion
//#region src/song/game.ts
var Fi = ["master:filter.frequency", "master:filter.Q"];
function Ii(e) {
	return Fi.includes(e);
}
var Li = {
	frequency: {
		min: 20,
		max: 2e4,
		default: 2e4,
		curve: "log"
	},
	Q: {
		min: .1,
		max: 20,
		default: Math.SQRT1_2,
		curve: "log"
	}
};
function Ri() {
	return {
		frequency: Li.frequency.default,
		Q: Li.Q.default
	};
}
function zi(e) {
	return e.frequency >= Li.frequency.max && Math.abs(e.Q - Li.Q.default) < 1e-6;
}
function Bi(e) {
	return e.masterFilter ?? Ri();
}
var Vi = [
	"jump",
	"stop",
	"fadeOut",
	"tapeStop"
], Hi = [
	"now",
	"beat",
	"bar"
], Ui = [
	"freeze",
	"muffled",
	"stop"
], Wi = [
	96,
	128,
	160,
	192,
	256
];
function Gi(e) {
	return Wi.includes(e);
}
var Ki = {
	dials: 32,
	curvePoints: 32,
	links: 64,
	layers: 64,
	swaps: 64,
	sections: 64,
	cues: 32,
	scenarios: 32,
	samples: 2e4,
	hits: 2e3
}, qi = 2e4, Ji = .75, Yi = "game-over";
function Xi() {
	return {
		mode: "freeze",
		muffleHz: 400,
		fadeSeconds: .4,
		levelDb: 0
	};
}
function Zi() {
	return [{
		id: Yi,
		name: "Game over",
		action: "tapeStop",
		landing: "now",
		seconds: Ji
	}];
}
function Qi() {
	return {
		links: [],
		layers: [],
		swaps: []
	};
}
function $i(e) {
	return e.cues ?? Zi();
}
function ea(e) {
	return e.pause ?? Xi();
}
function ta(e) {
	return e.rules ?? Qi();
}
function na(e) {
	return e.sections ?? [];
}
function ra(e, t) {
	let n = Math.min(e.max, Math.max(e.min, t));
	return e.step === "whole" ? Math.min(e.max, Math.max(e.min, Math.round(n))) : n;
}
function ia(e, t) {
	if (e.length === 0 || !Number.isFinite(t)) return null;
	let n = e[0];
	if (t <= n.x) return n.y;
	for (let n = 1; n < e.length; n++) {
		let r = e[n];
		if (t > r.x) continue;
		let i = e[n - 1];
		return r.x === i.x ? r.y : i.y + (t - i.x) / (r.x - i.x) * (r.y - i.y);
	}
	return e[e.length - 1].y;
}
function aa(e, t, n, r) {
	return r === null ? e >= t : r ? e >= t - Math.max(0, n) : e >= t;
}
function oa(e, t, n, r) {
	if (t === n) return n;
	let i = n > t ? e.riseSeconds : e.fallSeconds;
	if (!(i > 0)) return n;
	let a = Math.min(1, Math.max(0, r) / i);
	return a >= 1 ? n : t + (n - t) * a;
}
//#endregion
//#region src/playback/audio-deck.ts
var sa = .003;
function ca(e, t) {
	let n = /* @__PURE__ */ new Set(), r = !1, i = !1, a = (e, t) => {
		if (n.delete(e)) {
			if (e.source.onended = null, t) try {
				e.source.stop();
			} catch {}
			e.source.disconnect(), e.gain.disconnect();
		}
	};
	return {
		now: () => e.currentTime,
		decode: (t) => e.decodeAudioData(t.slice().buffer),
		open() {
			r || i || (r = !0, t.open());
		},
		close() {
			if (r) {
				r = !1;
				for (let t of n) t.fade(e.currentTime, sa);
				t.close();
			}
		},
		play(o, s, c, l) {
			if (!r || i) return null;
			let u = e.currentTime, d = Math.max(0, u - s), f = Math.max(0, c + d);
			if (!(f < o.duration)) return null;
			let p = s + d, m = e.createBufferSource();
			m.buffer = o;
			let h = e.createGain();
			h.gain.value = 1, m.connect(h), t.connect(h);
			let g = null, _ = (e) => g ? e <= g.t0 ? g.v0 : e >= g.t1 ? 0 : g.v0 * (1 - (e - g.t0) / (g.t1 - g.t0)) : 1, v = {
				source: m,
				gain: h,
				fade(t, r) {
					if (!n.has(v)) return;
					let i = Math.max(t, e.currentTime);
					if (i <= p) {
						if (g && g.t1 <= i) return;
						g = {
							t0: i,
							v0: 0,
							t1: i
						}, m.stop(i);
						return;
					}
					let a = Math.max(t, p, e.currentTime), o = a + Math.max(sa, r);
					if (g && o >= g.t1) return;
					let s = _(a);
					h.gain.cancelScheduledValues(a), h.gain.setValueAtTime(s, a), h.gain.linearRampToValueAtTime(0, o), g = {
						t0: a,
						v0: s,
						t1: o
					}, m.stop(o);
				}
			};
			return n.add(v), m.onended = () => {
				a(v, !1), l();
			}, m.start(p, f), {
				stop: v.fade,
				slump(t, r, i, a = 1) {
					if (!n.has(v)) return;
					let o = Math.max(i, e.currentTime);
					m.playbackRate.cancelScheduledValues(o), m.playbackRate.setValueAtTime(a, o), m.playbackRate.linearRampToValueAtTime(t, o + Math.max(sa, r));
				},
				release(t) {
					if (!n.has(v)) return;
					let r = Math.max(t, e.currentTime);
					m.playbackRate.cancelScheduledValues(r), m.playbackRate.setValueAtTime(1, r);
				}
			};
		},
		dispose() {
			if (!i) {
				i = !0;
				for (let e of [...n]) a(e, !0);
				r && t.close(), r = !1;
			}
		}
	};
}
var la = [
	"vox",
	"melody",
	"harmony",
	"bass",
	"kit",
	"perc"
];
function ua(e) {
	return la.includes(e);
}
function da() {
	return [{
		id: "reverb",
		name: "Reverb",
		type: "reverb",
		params: tn("reverb"),
		returnDb: 0,
		mute: !1
	}, {
		id: "delay",
		name: "Delay",
		type: "delay",
		params: tn("delay"),
		returnDb: 0,
		mute: !1
	}];
}
function fa(e) {
	return e.buses ?? da();
}
function pa(e) {
	return 3840 / e.unit;
}
function ma(e) {
	return pa(e) * e.beats;
}
function ha(e) {
	return e.startTick + e.lengthTicks;
}
function ga(e) {
	let t = 0;
	for (let n of e.tracks) for (let e of n.clips) t = Math.max(t, ha(e));
	return t;
}
function _a(e) {
	return e.some((e) => e.solo);
}
function va(e, t) {
	return e.mute ? !1 : !t || e.solo;
}
function ya(e) {
	return e === -Infinity ? 0 : Number.isFinite(e) ? 10 ** (Math.min(e, 12) / 20) : 1;
}
var ba = .003, xa = {
	fast: .05,
	slow: 1,
	slowAttack: .3
}, Sa = 1 - 1 / 20;
function Ca(e, t) {
	let n = e - t;
	return n > 0 ? n <= 1 ? -.95 * n * n / 2 : -.95 * (n - 1 / 2) : 0;
}
function wa(e, t) {
	return e < 0 ? e >= -.95 / 2 ? t + Math.sqrt(-2 * e / Sa) : t + 1 / 2 - e / Sa : -Infinity;
}
function Ta(e) {
	return -.6 * Ca(0, e);
}
var Ea = -.3, Da = -.9, Oa = -.6, ka = .001, Aa = .1, ja = 10 ** (Ea / 20), Ma = 10 ** (Da / 20), Na = ja - Ma;
function Pa(e) {
	let t = Math.abs(e);
	return t <= Ma ? e : Math.sign(e) * (Ma + Na * Math.tanh((t - Ma) / Na));
}
var Fa = 10 ** (.57 * .6 / 20), Ia = 1;
function La(e) {
	return typeof e == "number" && Number.isFinite(e) ? Math.min(1, Math.max(-1, e)) : 0;
}
function Ra(e) {
	return typeof e == "number" && Number.isFinite(e) ? Math.min(Ia, Math.max(0, e)) : 0;
}
function za(e) {
	let t = _a(e), n = /* @__PURE__ */ new Map();
	for (let r of e) n.set(r.id, va(r, t) ? ya(r.volume) : 0);
	return n;
}
//#endregion
//#region src/playback/buses.ts
function Ba(e) {
	return e.mute ? 0 : ya(Number.isFinite(e.returnDb) ? Math.min(6, Math.max(-60, e.returnDb)) : 0);
}
function Va(e, t) {
	return Ut(e, t, 12)[0];
}
function Ha(e, t) {
	return e === "reverb" ? typeof t.model == "string" ? t.model : "room" : e === "delay" ? qt(t) || typeof t.offset == "number" && t.offset > 0 ? "echo" : "plain" : e;
}
var Ua = (e) => typeof e.lowCut == "number" && e.lowCut > 20 || typeof e.highCut == "number" && e.highCut < 2e4;
function Wa(e, t) {
	let n = { wet: 1 };
	for (let t of en("chorus")) t.path !== "sync" && t.path !== "division" && (n[t.path] = e[t.path]);
	return n.frequency = Vt({ params: e }, t) ?? e.frequency, n;
}
function Ga(e, t, n, r) {
	let i = Ha(t, n);
	if (i === "room") return new e.Reverb({
		decay: n.decay,
		preDelay: n.preDelay,
		wet: 1
	});
	if (t === "reverb") return Wn(e, n);
	if (i === "echo") return Un(e, n, r, 12);
	if (t === "delay") return new e.FeedbackDelay({
		delayTime: Va(n, r),
		feedback: n.feedback,
		wet: 1,
		maxDelay: 12
	});
	let a = new e.Chorus(Wa(n, r));
	return a.start?.(), a;
}
var Ka = .02;
function qa(e, t, n, r, i) {
	let a = new e.Gain(1), o = new e.Gain(Ba(t));
	o.connect(n);
	let s = t.type, c = rn(s, t.params), l = r, u = null, d = null, f = Ba(t), p = t.name, m = 0, h = !1, g = null, _ = !1, v = () => {
		try {
			a.disconnect(), u?.dispose(), d?.dispose();
		} catch {}
		u = null, d = null;
	}, y = () => {
		if (!u) return;
		let t = s === "reverb" && Ua(c);
		if (t && d) {
			d.apply(c, l);
			return;
		}
		t !== (d !== null) && (u.disconnect(), d?.dispose(), d = t ? Gn(e, c) : null, d ? (u.connect(d), d.connect(o)) : u.connect(o));
	}, b = (e) => {
		if (v(), !h) {
			h = !0;
			try {
				i?.(`The ${Yt[s]} bus "${p}" could not be built, so its send is silent.`, e);
			} catch {}
		}
	}, x = () => {
		let t = ++m;
		try {
			let n = Ga(e, s, c, l);
			u = n, a.connect(n), n.connect(o), y();
			let r = n.ready;
			s === "reverb" && r && r.catch((e) => {
				t === m && !_ && b(e);
			});
		} catch (e) {
			b(e);
		}
	}, S = () => {
		g !== null && clearTimeout(g), g = null;
	}, C = () => {
		S(), g = setTimeout(() => {
			g = null, !(_ || s !== "reverb") && (v(), x());
		}, 250);
	};
	return x(), {
		id: t.id,
		input: a,
		output: o,
		update(t) {
			p = t.name;
			let n = rn(t.type, t.params);
			if (t.type !== s || Ha(t.type, n) !== Ha(s, c)) S(), s = t.type, c = n, v(), x();
			else {
				let e = {};
				for (let t of en(s)) n[t.path] !== c[t.path] && (e[t.path] = n[t.path]);
				c = n;
				let t = Object.keys(e).length > 0;
				if (t && Ha(s, c) === "room" && ("decay" in e || "preDelay" in e)) C();
				else if (t && !u) x();
				else if (t && u) try {
					Jn(u) ? u.apply(c, l) : s === "delay" ? u.set({
						delayTime: Va(c, l),
						feedback: c.feedback
					}) : s === "chorus" && u.set(Wa(c, l)), y();
				} catch {
					v(), x();
				}
			}
			let r = Ba(t);
			r !== f && (f = r, o.gain.rampTo(r, Ka, e.immediate()));
		},
		setTempo(e) {
			if (!(!Number.isFinite(e) || e <= 0 || e === l) && (l = e, u && c.sync === "on")) try {
				Jn(u) ? u.apply(c, l) : s === "delay" ? u.set({ delayTime: Va(c, l) }) : s === "chorus" && u.set({ frequency: Vt({ params: c }, l) });
			} catch {}
		},
		dispose() {
			_ = !0, S(), v(), a.dispose(), o.dispose();
		}
	};
}
//#endregion
//#region src/playback/transport/tone-ticks.ts
function Ja(e, t, n) {
	return e / (60 / t * 1) * n;
}
function Ya(e, t, n) {
	return e * (60 / t * 1) / n;
}
function Xa(e, t) {
	return e + t * Math.max(Math.abs(e) * 2 ** -52, Number.MIN_VALUE);
}
function Za(e, t, n) {
	let r = Ya(e, t, n);
	for (let i = 0; i < 64 && Math.floor(Ja(r, t, n)) < e; i++) r = Xa(r, 1);
	return r;
}
function Qa(e, t, n) {
	let r = Ya(e, t, n);
	for (let i = 0; i < 64 && Ja(r, t, n) > e; i++) r = Xa(r, -1);
	return r;
}
//#endregion
//#region src/playback/transport/tone.ts
var $a = 1e-6;
function eo(e) {
	let t = e.getTransport(), n = e.getContext();
	t.PPQ !== 960 && (t.PPQ = 960), t.swing = 0, t.loop = !1, t.loopStart = 0, t.loopEnd = Qa(3840, t.bpm.value, 960);
	let r = 0, i = 0, a = Infinity, o = null, s = 0, c = 0, l = 0, u = 0, d = /* @__PURE__ */ new Map(), f = /* @__PURE__ */ new Map(), p = /* @__PURE__ */ new Set(), m = /* @__PURE__ */ new Set(), h = /* @__PURE__ */ new Set(), g = !1, _ = (e) => Math.max(e, g ? t.immediate() : t.now()), v = (e) => {
		let t = g;
		g = !0;
		try {
			e();
		} finally {
			g = t;
		}
	}, y = (e) => e >= r - $a && e < a - $a, b = (e, t) => {
		!y(t) || t >= l - $a && t < u || v(() => e(t));
	}, x = (e) => {
		y(e) && (o && (s = o.start), v(() => {
			for (let t of [...p]) t(e);
		}));
	};
	return t.on("loop", x), {
		ppq: 960,
		immediate: () => t.immediate(),
		now: () => t.now(),
		isRunning: () => t.state === "started",
		start(e, n) {
			c++, t.start(e, `${n}i`), r = e, i = n, s = n, a = Infinity;
		},
		stop(e) {
			c++, t.stop(e), a = Math.min(a, e);
		},
		relocate(e, n) {
			t.stop(e), t.start(e, `${n}i`), r = e, i = n, s = n, a = Infinity;
			let o = ++c, d = t.now(), p = 60 / (t.bpm.getValueAtTime(e) * 960), m = Math.max(0, Math.ceil((d - e) / p - 1e-9));
			l = e, u = e + m * p - $a;
			for (let t = n; t < n + m; t++) {
				let r = f.get(t);
				if (r) {
					for (let [i, a] of [...r]) if (f.get(t)?.has(i) && (v(() => a(e + (t - n) * p)), o !== c)) return;
				}
			}
		},
		ticksAt(e) {
			if (e < r) return i;
			let n = t.getTicksAtTime(e);
			return o && s < o.end && n >= o.end ? o.start + (n - o.end) % (o.end - o.start) : Math.max(0, n);
		},
		tempo: () => t.bpm.value,
		setTempo(e) {
			t.bpm.value = e;
		},
		setTempoAt(e, n) {
			if (!Number.isFinite(e) || e <= 0) return;
			let r = _(n);
			t.bpm.cancelAndHoldAtTime(r), t.bpm.setValueAtTime(e, r);
		},
		rampTempo(e, n, r, i = "exponential") {
			i === "linear" ? t.bpm.linearRampTo(e, n, _(r)) : t.bpm.rampTo(e, n, _(r));
		},
		cancelTempo(e) {
			t.bpm.cancelScheduledValues(e);
		},
		setTimeSignature(e, n) {
			t.timeSignature = [e, n];
		},
		setLoop(e) {
			if (e) {
				let n = t.bpm.value;
				t.loopStart = Za(e.startTick, n, 960), t.loopEnd = Qa(e.endTick, n, 960);
			}
			t.loop = e !== null, o = e && e.endTick > e.startTick ? {
				start: e.startTick,
				end: e.endTick
			} : null;
		},
		onLoop(e) {
			return p.add(e), () => void p.delete(e);
		},
		scheduleTick(e, n) {
			let r = t.schedule((e) => b(n, e), Za(e, t.bpm.value, 960));
			d.set(r, e);
			let i = f.get(e);
			return i || f.set(e, i = /* @__PURE__ */ new Map()), i.set(r, n), r;
		},
		clearTick(e) {
			let n = d.get(e);
			if (n === void 0) return;
			d.delete(e);
			let r = f.get(n);
			r?.delete(e), r?.size === 0 && f.delete(n), t.clear(e);
		},
		setTimeout(e, t) {
			let r = n.setTimeout(() => {
				m.delete(r), e();
			}, t);
			return m.add(r), r;
		},
		clearTimeout(e) {
			m.delete(e), n.clearTimeout(e);
		},
		setInterval(e, t) {
			let r = n.setInterval(e, t);
			return h.add(r), r;
		},
		clearInterval(e) {
			h.delete(e), n.clearInterval(e);
		},
		dispose() {
			for (let e of d.keys()) t.clear(e);
			d.clear(), f.clear(), p.clear(), t.off("loop", x);
			for (let e of m) n.clearTimeout(e);
			m.clear();
			for (let e of h) n.clearInterval(e);
			h.clear();
		}
	};
}
//#endregion
//#region src/playback/engine/tone.ts
function to(e) {
	return e;
}
var no = (e) => e;
function ro(e) {
	return (t) => ca(e.getContext(), {
		open() {},
		connect: (n) => e.connect(n, no(t)),
		close() {}
	});
}
function io(e) {
	return {
		rampTo: (t, n, r) => void e.rampTo(t, n, r),
		setAt: (t, n) => void e.setValueAtTime(t, n),
		linearTo: (t, n) => void e.linearRampToValueAtTime(t, n),
		cancelFrom: (t) => void e.cancelScheduledValues(t),
		holdAt: (t) => void e.cancelAndHoldAtTime(t)
	};
}
var ao = Li.frequency.max, oo = Li.Q.default, so = .005;
function co(e) {
	return (t, n) => {
		try {
			e ? e(t, n) : console.error(t, n);
		} catch {}
	};
}
function lo(e, t = {}) {
	let n = /* @__PURE__ */ new WeakMap(), r = [], i = (e, n) => {
		let i = t.afterSafety, a = r.at(-1)?.[1] ?? i.from;
		a.disconnect(i.to), a.connect(e), n.connect(i.to), r.push([e, n]);
	}, a = (e) => {
		let n = t.afterSafety, i = r.findIndex(([t]) => t === e);
		if (i < 0) return;
		let [, a] = r[i], o = i === 0 ? n.from : r[i - 1][1], s = i === r.length - 1 ? n.to : r[i + 1][0];
		o.disconnect(e), a.disconnect(s), o.connect(s), r.splice(i, 1);
	}, o = (e, n) => {
		if (!t.meter) return null;
		try {
			return t.meter(e);
		} catch (e) {
			return n("A level meter could not be attached.", e), null;
		}
	};
	return {
		destination: to(e.getDestination()),
		createTransport: () => eo(e),
		createTrack(t, r, i) {
			let a = co(i), s = new e.Gain(r.gain), c = new e.Panner({
				pan: r.pan,
				channelCount: 2
			});
			s.connect(c), c.connect(no(t));
			let l = o(c, a), u = /* @__PURE__ */ new Map(), d = (e) => {
				try {
					c.disconnect(e.gain);
				} catch {}
				e.gain.disconnect(), e.gain.dispose();
			};
			return {
				input: to(s),
				gain: io(s.gain),
				pan: io(c.pan),
				setSend(t, r, i, a) {
					let o = u.get(t);
					if (o) {
						if (o.level === r) return;
						o.level = r, o.gain.gain.rampTo(r, i, a);
						return;
					}
					let s = n.get(t);
					if (r <= 0 || !s) return;
					let l = new e.Gain(r);
					c.connect(l), l.connect(s), u.set(t, {
						gain: l,
						level: r
					});
				},
				dropSend(e) {
					let t = u.get(e);
					t && (d(t), u.delete(e));
				},
				readPeak: () => l ? l.read() : null,
				dispose() {
					for (let e of u.values()) d(e);
					u.clear(), l?.dispose(), c.dispose(), s.dispose();
				}
			};
		},
		createBus(t, r, i, a) {
			let s = co(a), c = qa(e, t, no(r), i, s), l = o(c.output, s), u = {
				id: t.id,
				update: (e) => c.update(e),
				setTempo: (e) => c.setTempo(e),
				readPeak: () => l ? l.read() : null,
				dispose() {
					l?.dispose(), c.dispose();
				}
			};
			return n.set(u, c.input), u;
		},
		createInstrument: (t, n, r) => Pi(e, n, no(t), r),
		createMusicChain(n, r) {
			let o = co(r), s = e.getContext(), c = !1, l = new e.Gain(1), u = new e.Gain(1), d = new e.Gain(1), f = new e.Gain(1), p = new e.Gain(1), m = new e.Gain(1);
			d.connect(f), f.connect(p);
			let h = t.afterSafety !== void 0;
			h ? i(d, p) : p.connect(no(n));
			let g = (t, n, r) => {
				t.rampTo(n, Math.max(so, r), e.immediate());
			}, _ = (t, n) => {
				let r = null, i = null;
				t.connect(n);
				let a = () => {
					i !== null && s.clearTimeout(i), i = null;
				}, l = () => {
					r && (t.disconnect(r), r.disconnect(), r.dispose(), r = null, t.connect(n));
				};
				return {
					set(u, d, f) {
						if (c) return;
						let p = u >= ao && Math.abs(d - oo) < 1e-6;
						(!p || r && i === null) && (p || a(), r || (r = new e.Filter({
							type: "lowpass",
							frequency: ao,
							Q: oo
						}), r.connect(n), t.disconnect(n), t.connect(r)), g(r.frequency, Math.min(ao, u), f), g(r.Q, d, f), p && (i = s.setTimeout(() => {
							i = null;
							try {
								l();
							} catch (e) {
								o("The music filter could not step aside.", e);
							}
						}, Math.max(so, f) + .05)));
					},
					dispose() {
						a(), r?.dispose(), r = null;
					}
				};
			}, v = {
				master: _(l, u),
				muffle: _(u, m),
				host: _(m, h ? no(n) : d)
			};
			return {
				input: to(l),
				setLowpass: (e, t, n, r) => v[e].set(t, n, r),
				cue: io(d.gain),
				pause: io(f.gain),
				hidden: io(p.gain),
				dispose() {
					if (!c) {
						c = !0;
						for (let e of Object.values(v)) e.dispose();
						h && a(d);
						for (let e of [
							l,
							u,
							m,
							d,
							f,
							p
						]) e.dispose();
					}
				}
			};
		}
	};
}
//#endregion
//#region src/song/master.ts
var uo = {
	gainDb: {
		min: -24,
		max: 12,
		default: -8,
		curve: "linear"
	},
	ceilingDb: {
		min: -12,
		max: -1,
		default: -1,
		curve: "linear"
	},
	release: {
		min: 10,
		max: 1e3,
		default: "auto",
		curve: "log"
	}
}, fo = Object.freeze({
	gainDb: uo.gainDb.default,
	limiter: !0,
	ceilingDb: uo.ceilingDb.default,
	release: uo.release.default
});
function po() {
	return { ...fo };
}
function mo(e) {
	return e.gainDb === fo.gainDb && e.limiter === fo.limiter && e.ceilingDb === fo.ceilingDb && e.release === fo.release;
}
function ho(e, t) {
	return e.gainDb === t.gainDb && e.limiter === t.limiter && e.ceilingDb === t.ceilingDb && e.release === t.release;
}
function go(e) {
	return e?.master ?? fo;
}
var _o = (e, t, n) => Math.min(n, Math.max(t, e)), vo = (e) => typeof e == "number" && Number.isFinite(e), yo = (e, t) => Object.hasOwn(e, t) ? e[t] : void 0;
function bo(e) {
	if (typeof e != "object" || !e || Array.isArray(e)) return null;
	let t = e, { gainDb: n, ceilingDb: r, release: i } = uo, a = yo(t, "gainDb"), o = yo(t, "limiter"), s = yo(t, "ceilingDb"), c = yo(t, "release");
	return {
		gainDb: vo(a) ? _o(a, n.min, n.max) : n.default,
		limiter: typeof o != "boolean" || o,
		ceilingDb: vo(s) ? _o(s, r.min, r.max) : r.default,
		release: vo(c) ? _o(c, i.min, i.max) : "auto"
	};
}
var xo = 16385;
function So(e) {
	let t = new e.Compressor({
		threshold: Oa,
		ratio: 20,
		knee: 0,
		attack: ka,
		release: Aa
	}), n = new e.Gain(1 / (Fa * 4)), r = new e.WaveShaper((e) => Pa(e * 4), xo);
	t.connect(n), n.connect(r);
	let i = zn(e, t);
	return {
		input: t,
		output: r,
		clipInput: n,
		get reduction() {
			let e = t.reduction;
			return Number.isFinite(e) ? Math.min(0, e) : 0;
		},
		dispose() {
			i(), t.dispose(), n.dispose(), r.dispose();
		}
	};
}
//#endregion
//#region src/playback/master-stage.ts
var Co = .03, wo = .02, To = 1 - 1 / 20, Eo = (e) => 10 / (e * To), Do = .05, Oo = .02, ko = .006;
function Ao() {
	let e = -Infinity, t = -Infinity, n = 0, r = !1, i = xa.fast;
	return {
		step(a, o, s) {
			let c = Number.isFinite(a) ? Math.min(0, a) : 0, l = wa(c, s), u = c <= n + Do ? l : -Infinity;
			n = c;
			let d = r, f = t;
			r = u === -Infinity, t = d && r ? Math.min(l, t - Eo(i) * o) : l;
			let p = f - l, m = d ? o : p > 0 ? Math.min(o, p / Eo(i)) : 0;
			if (u > e) {
				let t = 10 ** (u / 20), n = t + (10 ** (e / 20) - t) * Math.exp(-o / xa.slowAttack);
				e = 20 * Math.log10(n);
			} else e -= Eo(xa.slow) * m;
			let h = Math.max(t - Eo(xa.fast) * o, e - Eo(xa.slow) * o);
			return i = !(t > s) || h <= s ? xa.fast : h >= t ? xa.slow : Math.min(xa.slow, Math.max(xa.fast, 10 * o / (To * (t - h)))), i;
		},
		reset() {
			e = -Infinity, t = -Infinity, n = 0, r = !1, i = xa.fast;
		}
	};
}
var jo = (e) => e === "auto" ? xa.fast : e / 1e3;
function Mo(e, t = 0) {
	let n = po(), r = e.getContext(), i = new e.Gain(ya(n.gainDb)), a = new e.Compressor({
		threshold: n.ceilingDb,
		ratio: 20,
		knee: 1,
		attack: ba,
		release: jo(n.release)
	}), o = new e.Gain(ya(-Ta(n.ceilingDb))), s = So(e), c = new e.Gain(ya(Math.min(0, t))), l = new e.Gain(1), u = new e.Gain(0);
	i.connect(l), l.connect(a), a.connect(o), o.connect(s.input), i.connect(u), u.connect(s.input), s.output.connect(c);
	let d = zn(e, a), f = Ao(), p = null, m = 0, h = () => {
		let t = e.immediate(), r = t - m;
		m = t, r > 0 && a.release.setValueAtTime(f.step(a.reduction, r, n.ceilingDb), t);
	}, g = () => {
		let t = n.limiter && n.release === "auto";
		!t && p !== null && (r.clearInterval(p), p = null), t && p === null && (f.reset(), m = e.immediate(), a.release.setValueAtTime(xa.fast, m), p = r.setInterval(h, wo));
	};
	return g(), {
		input: i,
		tap: i,
		afterSafety: {
			from: s.output,
			to: c
		},
		output: c,
		get reduction() {
			let e = n.limiter ? a.reduction : 0;
			return (Number.isFinite(e) ? Math.min(0, e) : 0) + s.reduction;
		},
		clipTap: s.clipInput,
		get safetyReduction() {
			return s.reduction;
		},
		setMaster(t) {
			if (ho(t, n)) return;
			let r = n;
			if (n = { ...t }, t.gainDb !== r.gainDb && i.gain.rampTo(ya(t.gainDb), Co), a.threshold.value = t.ceilingDb, o.gain.value = ya(-Ta(t.ceilingDb)), g(), t.release !== r.release && t.release !== "auto" && (a.release.value = jo(t.release)), t.limiter !== r.limiter) {
				let n = e.now();
				l.gain.rampTo(+!!t.limiter, Oo, n), u.gain.rampTo(+!t.limiter, Oo, n + ko);
			}
		},
		setVolumeDb(e, t, n) {
			c.gain.rampTo(ya(Math.min(0, e)), t, n);
		},
		dispose() {
			p !== null && r.clearInterval(p), p = null, d(), i.dispose(), l.dispose(), u.dispose(), a.dispose(), o.dispose(), s.dispose(), c.dispose();
		}
	};
}
//#endregion
//#region src/song/tempo.ts
function No(e) {
	return e.glideTo === void 0 ? 0 : (e.glideTo - e.bpm) * 960 / (e.endTick - e.tick);
}
function Po(e, t) {
	let n = t / 960, r = No(e);
	return r === 0 ? 60 * n / e.bpm : 60 * Math.log1p(r * n / e.bpm) / r;
}
function Fo(e, t) {
	let n = No(e);
	return (n === 0 ? t * e.bpm / 60 : e.bpm * Math.expm1(n * t / 60) / n) * 960;
}
function Io(e, t, n) {
	let r = 0, i = e.length - 1;
	for (; r < i;) {
		let a = r + i + 1 >> 1;
		n(e[a]) <= t ? r = a : i = a - 1;
	}
	return r;
}
function Lo(e, t) {
	let n = [{
		tick: 0,
		bpm: e,
		glide: !1
	}];
	for (let e of t) {
		let t = n[n.length - 1];
		e.tick === t.tick ? n[n.length - 1] = {
			tick: t.tick,
			bpm: e.bpm,
			glide: e.glide === !0
		} : e.tick > t.tick && n.push({
			tick: e.tick,
			bpm: e.bpm,
			glide: e.glide === !0
		});
	}
	let r = [], i = 0, a = e;
	for (let e = 0; e < n.length; e++) {
		let t = n[e], o = n[e + 1], s = {
			tick: t.tick,
			bpm: t.bpm,
			endTick: o?.tick ?? Infinity,
			seconds: i
		};
		t.glide && o && (s.glideTo = o.bpm), r.push(s), a = Math.max(a, t.bpm), o && (i += Po(s, o.tick - t.tick));
	}
	let o = (e) => r[Io(r, e, (e) => e.tick)], s = (e) => {
		let t = o(e);
		return t.seconds + Po(t, e - t.tick);
	};
	return {
		segments: r,
		fastestBpm: a,
		bpmAt(e) {
			let t = o(e);
			return t.glideTo === void 0 || e <= t.tick ? t.bpm : t.bpm + No(t) * (e - t.tick) / 960;
		},
		secondsAt: s,
		secondsBetween: (e, t) => s(t) - s(e),
		tickAtSeconds(e) {
			let t = r[Io(r, e, (e) => e.seconds)], n = t.tick + Fo(t, e - t.seconds);
			return Math.min(n, t.endTick);
		},
		changeAt: o
	};
}
var Ro = /* @__PURE__ */ new WeakMap(), zo = null;
function Bo(e) {
	let t = e.tempoChanges;
	if (!t || t.length === 0) return zo?.segments[0].bpm !== e.bpm && (zo = Lo(e.bpm, [])), zo;
	let n = Ro.get(t);
	return n?.segments[0].bpm !== e.bpm && (n = Lo(e.bpm, t), Ro.set(t, n)), n;
}
//#endregion
//#region src/playback/audio-follow.ts
var Vo = .005, Ho = .1;
function Uo(e, t) {
	let n = null, r = /* @__PURE__ */ new Set(), i = null, a = !1, o = null, s = null, c = (e, t) => {
		for (let n of r) n.stop(e, t);
	}, l = (e) => {
		if (!o) return 1;
		let t = Math.min(1, Math.max(0, (e - o.time) / o.seconds));
		return o.from + (o.rate - o.from) * t;
	}, u = (e, i) => {
		if (!n) return;
		let a = t.play(n.buffer, e, i, () => r.delete(a));
		a && (r.add(a), o && a.slump(o.rate, Math.max(0, o.time + o.seconds - e), e, l(e)));
	}, d = (e, t, r) => {
		if (!n) return;
		let i = n.secondsAt(t);
		u(e, n.lead + i), r && u(e, n.lead + n.passSeconds + i);
	}, f = () => {
		if (s === null) return;
		let e = s;
		s = null, c(e, Ho);
	}, p = e.onLoop((e) => {
		n && i && (i.endTick < n.passTicks && c(e, Vo), a = !0, d(e, i.startTick, !1));
	});
	return {
		transport: {
			ppq: e.ppq,
			immediate: () => e.immediate(),
			now: () => e.now(),
			isRunning: () => e.isRunning(),
			ticksAt: (t) => e.ticksAt(t),
			tempo: () => e.tempo(),
			setTempo: (t) => e.setTempo(t),
			setTempoAt: (t, n) => e.setTempoAt(t, n),
			setTimeSignature: (t, n) => e.setTimeSignature(t, n),
			onLoop: (t) => e.onLoop(t),
			scheduleTick: (t, n) => e.scheduleTick(t, n),
			clearTick: (t) => e.clearTick(t),
			setTimeout: (t, n) => e.setTimeout(t, n),
			clearTimeout: (t) => e.clearTimeout(t),
			setInterval: (t, n) => e.setInterval(t, n),
			clearInterval: (t) => e.clearInterval(t),
			start(t, r) {
				if (e.start(t, r), !n) return;
				let i = s;
				s = null, c(i === null ? t : Math.min(i, t), Vo), (r <= 0 || i !== null) && (a = !1), d(t, r, a);
			},
			stop(t) {
				let r = n !== null && !i && e.ticksAt(t) >= n.endTick;
				e.stop(t), n && !r && (s = Math.min(s ?? Infinity, t), queueMicrotask(f));
			},
			relocate(t, r) {
				e.relocate(t, r), n && (s = null, c(t, Vo), a = !1, d(t, r, !1));
			},
			setLoop(t) {
				e.setLoop(t), i = t && { ...t };
			},
			rampTempo(t, i, a, s) {
				let c = e.tempo();
				if (e.rampTempo(t, i, a, s), n && s === "linear" && c > 0) {
					o = {
						from: 1,
						rate: t / c,
						seconds: Math.max(.001, i),
						time: a
					};
					for (let e of r) e.slump(o.rate, o.seconds, a);
				}
			},
			cancelTempo(t) {
				if (e.cancelTempo(t), o) {
					o = null;
					for (let e of r) e.release(t);
				}
			},
			dispose() {
				p(), e.dispose();
			}
		},
		setSong(i) {
			if (s = null, c(t.now(), Vo), r = /* @__PURE__ */ new Set(), n = i, a = !1, o = null, !i) return t.close();
			if (t.open(), !e.isRunning()) return;
			let l = e.now();
			d(l, e.ticksAt(l), !1);
		},
		dispose() {
			s = null, c(t.now(), Vo), n = null, p(), t.dispose();
		}
	};
}
//#endregion
//#region src/song/key.ts
var Wo = [
	"major",
	"minor",
	"harmonic-minor",
	"melodic-minor",
	"major-pentatonic",
	"minor-pentatonic",
	"blues",
	"dorian",
	"phrygian",
	"lydian",
	"mixolydian"
];
function Go(e) {
	return Wo.includes(e);
}
function Ko(e) {
	return (Math.round(e) % 12 + 12) % 12;
}
function qo(e) {
	if (typeof e != "object" || !e || Array.isArray(e)) return null;
	let t = Object.hasOwn(e, "root") ? e.root : void 0, n = Object.hasOwn(e, "scale") ? e.scale : void 0;
	return typeof t != "number" || !Number.isFinite(t) || !Go(n) ? null : {
		root: Ko(t),
		scale: n
	};
}
var Jo = [
	"maj",
	"min",
	"dim",
	"aug",
	"sus2",
	"sus4",
	"5",
	"6",
	"min6",
	"7",
	"maj7",
	"min7",
	"m7b5",
	"dim7",
	"minmaj7",
	"7sus4",
	"add9",
	"9",
	"maj9",
	"min9",
	"11",
	"min11",
	"13",
	"maj13"
];
function Yo(e) {
	return Jo.includes(e);
}
//#endregion
//#region src/song/chords.ts
var Xo = 1024;
Object.freeze({
	root: 0,
	scale: "major"
});
function Zo(e) {
	return e.startTick + e.lengthTicks;
}
function Qo(e, t) {
	let n = null;
	for (let r of e.sections ?? []) t >= r.startTick && t < r.endTick && (!n || r.startTick >= n.startTick) && (n = r);
	return n;
}
function $o(e, t) {
	return Qo(e, t)?.key ?? e.key ?? null;
}
//#endregion
//#region src/song/meter.ts
function es(e, t, n) {
	let r = 0, i = e.length - 1;
	for (; r < i;) {
		let a = r + i + 1 >> 1;
		n(e[a]) <= t ? r = a : i = a - 1;
	}
	return r;
}
function ts(e, t) {
	let n = [{
		tick: 0,
		meter: {
			beats: e.beats,
			unit: e.unit
		}
	}];
	for (let e of t) {
		let t = n[n.length - 1], r = {
			beats: e.beats,
			unit: e.unit
		};
		e.tick === t.tick ? n[n.length - 1] = {
			tick: t.tick,
			meter: r
		} : e.tick > t.tick && n.push({
			tick: e.tick,
			meter: r
		});
	}
	let r = [], i = 1;
	for (let e = 0; e < n.length; e++) {
		let { tick: t, meter: a } = n[e], o = n[e + 1]?.tick ?? Infinity, s = ma(a);
		r.push({
			tick: t,
			meter: a,
			barTicks: s,
			beatTicks: pa(a),
			bar: i,
			endTick: o
		}), o !== Infinity && (i += Math.ceil((o - t) / s));
	}
	let a = (e) => r[es(r, e, (e) => e.tick)], o = (e, t) => {
		let n = Math.max(0, e), r = a(n), i = r.tick + Math.ceil((n - r.tick) / t(r)) * t(r);
		return Math.min(i, r.endTick);
	}, s = (e) => o(e, (e) => e.barTicks);
	return {
		segments: r,
		segmentAt: a,
		meterAt: (e) => a(e).meter,
		barAt(e) {
			let t = Math.max(0, Number.isFinite(e) ? e : 0), n = a(t), r = Math.floor((t - n.tick) / n.barTicks), i = t - n.tick - r * n.barTicks, o = Math.min(n.meter.beats - 1, Math.floor(i / n.beatTicks));
			return {
				bar: n.bar + r,
				beat: o + 1,
				fraction: (i - o * n.beatTicks) / n.beatTicks
			};
		},
		barStart(e) {
			let t = Math.max(1, Math.floor(e)), n = r[es(r, t, (e) => e.bar)];
			return n.tick + (t - n.bar) * n.barTicks;
		},
		barLineAtOrAfter: s,
		beatLineAtOrAfter: (e) => o(e, (e) => e.beatTicks),
		barLines(e, t) {
			let n = [];
			if (!Number.isFinite(e) || !Number.isFinite(t)) return n;
			let i = s(e), a = es(r, i, (e) => e.tick), o = r[a], c = o.bar + Math.round((i - o.tick) / o.barTicks);
			for (; i < t;) {
				n.push({
					tick: i,
					bar: c,
					meter: o.meter
				});
				let e = Math.min(i + o.barTicks, o.endTick);
				if (e <= i) break;
				i = e, c++, i === o.endTick && (o = r[++a]);
			}
			return n;
		},
		beatTicksAt: (e) => a(e).beatTicks,
		barTicksAt: (e) => a(e).barTicks
	};
}
var ns = /* @__PURE__ */ new WeakMap(), rs = null, is = (e, t) => e.beats === t.beats && e.unit === t.unit;
function as(e) {
	let t = e.meterChanges;
	if (!t || t.length === 0) return (!rs || !is(rs.segments[0].meter, e.timeSignature)) && (rs = ts(e.timeSignature, [])), rs;
	let n = ns.get(t);
	return (!n || !is(n.segments[0].meter, e.timeSignature)) && (n = ts(e.timeSignature, t), ns.set(t, n)), n;
}
//#endregion
//#region src/song/glide.ts
var os = .18, ss = 1200, cs = .01, ls = 1024;
function us(e, t) {
	return !e.ignoresGlide && !t?.kit;
}
function ds(e, t, n) {
	let r;
	for (let n of e ?? []) n.tick < t && (!r || n.tick >= r.tick) && (r = n);
	if (!r) return null;
	let i = Math.max(0, n(r.tick));
	return r.rise - i >= .01 ? {
		tick: t,
		depth: r.depth * (1 - i / r.rise),
		rise: r.rise - i
	} : null;
}
var fs = {
	hz: on.hz,
	depth: on.depth,
	delay: on.delay,
	fade: on.fade
}, ps = 64, ms = 256;
function hs(e) {
	if (typeof e != "string") return null;
	if (e === "repeat:hz") return {
		kind: "repeat",
		path: "hz"
	};
	if (e.startsWith("lfo:")) {
		let t = e.indexOf(":", 4), n = e.slice(4, t), r = e.slice(t + 1);
		return t > 4 && Object.hasOwn(fs, r) ? {
			kind: "lfo",
			lfoId: n,
			path: r
		} : null;
	}
	return mn(e);
}
function gs(e, t) {
	return t.kind === "layer" ? e.layers[t.layer] : void 0;
}
function _s(e, t) {
	return t.kind === "fx" ? e.effects?.find((e) => e.id === t.effectId) : void 0;
}
function vs(e, t) {
	return t.kind === "lfo" ? e.lfos?.find((e) => e.id === t.lfoId) : void 0;
}
function ys(e, t) {
	let n = hs(t);
	if (!n) return null;
	if (n.kind === "layer") {
		let t = gs(e, n);
		return t ? n.path === "volume" ? dn : Ne(t.voiceType, n.path) ?? null : null;
	}
	if (n.kind === "fx") {
		let t = _s(e, n);
		return t ? Bt(t.type, n.path) ?? null : null;
	}
	return n.kind === "repeat" ? e.repeat ? cn.hz : null : vs(e, n) ? fs[n.path] : null;
}
function bs(e, t) {
	let n = ys(e, t), r = hs(t);
	if (n) {
		if (r.kind === "layer") {
			let t = gs(e, r);
			return (r.path === "volume" ? t.volume : t.params[r.path]) ?? n.default;
		}
		return r.kind === "fx" ? _s(e, r).params[r.path] ?? n.default : r.kind === "repeat" ? e.repeat.hz : vs(e, r)[r.path] ?? n.default;
	}
}
function xs(e, t, n) {
	let r = ys(e, t);
	return r ? Fe(r, n) : void 0;
}
function Ss(e, t, n) {
	let r = xs(e, t, n);
	if (r === void 0 || bs(e, t) === r) return e;
	let i = hs(t);
	if (i.kind === "layer") {
		let t = e.layers.map((e, t) => t === i.layer ? i.path === "volume" ? {
			...e,
			volume: r
		} : {
			...e,
			params: {
				...e.params,
				[i.path]: r
			}
		} : e);
		return {
			...e,
			layers: t
		};
	}
	if (i.kind === "fx") {
		let t = e.effects.map((e) => e.id === i.effectId ? {
			...e,
			params: {
				...e.params,
				[i.path]: r
			}
		} : e);
		return {
			...e,
			effects: t
		};
	}
	if (i.kind === "repeat") return {
		...e,
		repeat: {
			...e.repeat,
			hz: r
		}
	};
	let a = (e) => {
		let t = {
			...e,
			[i.path]: r
		};
		return (i.path === "delay" || i.path === "fade") && r === 0 && delete t[i.path], t;
	};
	return {
		...e,
		lfos: e.lfos.map((e) => e.id === i.lfoId ? a(e) : e)
	};
}
function Cs(e, t) {
	if (!t) return e;
	let n = e;
	for (let [e, r] of Object.entries(t)) n = Ss(n, e, r);
	return n;
}
function ws(e, t) {
	return Cs(e, t?.overrides?.[e.id]);
}
function Ts(e, t) {
	let n = new Set(e.tracks.map((e) => e.instrumentId)), r = t.filter((e) => n.has(e.id)).map((t) => ws(t, e));
	if (!e.overrides) return {
		song: e,
		instruments: r
	};
	let { overrides: i, ...a } = e;
	return {
		song: a,
		instruments: r
	};
}
function Es(e) {
	return typeof e == "string" || typeof e == "boolean" || typeof e == "number" && Number.isFinite(e);
}
function Ds(e, t, n, r) {
	if (e === void 0) return null;
	if (typeof e != "object" || !e || Array.isArray(e)) return n(`${r} had unreadable instrument overrides, so they were dropped.`), null;
	let i = {}, a = 0;
	for (let n of Object.keys(e).slice(0, 256)) {
		let r = e[n];
		if (!t.has(n) || typeof r != "object" || !r || Array.isArray(r)) {
			a++;
			continue;
		}
		if (Object.keys(i).length >= ps) break;
		let o = {}, s = 0;
		for (let e of Object.keys(r).slice(0, ms * 4)) {
			if (s >= ms) break;
			let t = r[e];
			if (!hs(e) || !Es(t)) {
				a++;
				continue;
			}
			o[e] = t, s++;
		}
		s > 0 && (i[n] = o);
	}
	return a > 0 && n(`${r}: dropped overrides for instruments or knobs that don't exist.`), Object.keys(i).length > 0 ? i : null;
}
//#endregion
//#region src/song/swing.ts
var Os = [{
	step: "1/16",
	ticks: 240,
	label: "16ths"
}, {
	step: "1/8",
	ticks: 480,
	label: "8ths"
}], ks = "1/16";
function As(e) {
	return Os.some((t) => t.step === e);
}
function js(e) {
	return Os.find((t) => t.step === e)?.ticks ?? 240;
}
function Ms(e, t, n) {
	let r = n * 2, i = Math.floor(e / r), a = e - i * r, o = n + t * n / 2;
	return i * r + (a <= n ? a * o / n : o + (a - n) * (r - o) / n);
}
var Ns = /* @__PURE__ */ new WeakMap();
function Ps(e, t) {
	let n = t.swing;
	if (!n || !(n.amount > 0) || e.length === 0) return e;
	let r = t.startTick ?? 0, i = js(n.step), a = `${r}:${t.lengthTicks}:${n.amount}:${i}`, o = Ns.get(t);
	if (o && o.notes === e && o.key === a) return o.out;
	let s = e.map((e) => {
		if (!(e.tick >= 0 && e.tick < t.lengthTicks)) return e;
		let a = Math.round(Ms(r + e.tick, n.amount, i)) - r, o = Math.round(Ms(r + e.tick + e.durationTicks, n.amount, i)) - r, s = Math.min(a, t.lengthTicks - 1);
		return {
			...e,
			tick: s,
			durationTicks: Math.max(1, o - s)
		};
	});
	return Ns.set(t, {
		notes: e,
		key: a,
		out: s
	}), s;
}
function Fs(e) {
	return e.tracks.some((e) => e.clips.some((e) => e.swing)) ? {
		...e,
		tracks: e.tracks.map((e) => e.clips.some((e) => e.swing) ? {
			...e,
			clips: e.clips.map((e) => {
				if (!e.swing) return e;
				let { swing: t, poolId: n, ...r } = e;
				return {
					...r,
					notes: Ps(e.notes, e)
				};
			})
		} : e)
	} : e;
}
function Is(e) {
	if (typeof e != "object" || !e) return null;
	let t = e, n = Object.hasOwn(t, "amount") ? t.amount : void 0, r = typeof n == "number" && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0, i = Object.hasOwn(t, "step") && As(t.step) ? t.step : ks;
	return r === 0 && i === "1/16" ? null : {
		amount: r,
		step: i
	};
}
var Ls = .5, Rs = 3840, zs = [
	{
		size: "1/4",
		ticks: 960,
		label: "1/4",
		group: "straight"
	},
	{
		size: "1/8",
		ticks: 480,
		label: "1/8",
		group: "straight"
	},
	{
		size: "1/16",
		ticks: 240,
		label: "1/16",
		group: "straight"
	},
	{
		size: "1/32",
		ticks: 120,
		label: "1/32",
		group: "straight"
	},
	{
		size: "1/2t",
		ticks: 1280,
		label: "1/2 triplet",
		group: "triplet"
	},
	{
		size: "1/4t",
		ticks: 640,
		label: "1/4 triplet",
		group: "triplet"
	},
	{
		size: "1/8t",
		ticks: 320,
		label: "1/8 triplet",
		group: "triplet"
	},
	{
		size: "1/16t",
		ticks: 160,
		label: "1/16 triplet",
		group: "triplet"
	},
	{
		size: "1/32t",
		ticks: 80,
		label: "1/32 triplet",
		group: "triplet"
	},
	{
		size: "1/4q",
		ticks: 768,
		label: "1/4 quintuplet",
		group: "quintuplet"
	},
	{
		size: "1/8q",
		ticks: 384,
		label: "1/8 quintuplet",
		group: "quintuplet"
	},
	{
		size: "1/16q",
		ticks: 192,
		label: "1/16 quintuplet",
		group: "quintuplet"
	}
], Bs = [
	"1/4",
	"1/8",
	"1/16",
	"1/32"
];
function Vs(e) {
	return zs.some((t) => t.size === e);
}
function Hs(e) {
	return Bs.includes(e);
}
function Us(e) {
	return Hs(e);
}
function Ws(e) {
	return zs.find((t) => t.size === e)?.ticks ?? 240;
}
function Gs(e) {
	return typeof e == "string" ? {
		num: Ws(e),
		den: 1
	} : {
		num: e.m * Ws(e.of),
		den: e.n
	};
}
function Ks(e, t) {
	let n = Gs(e), r = Gs(t);
	return n.num * r.den === r.num * n.den;
}
var qs = (e, t) => t === 0 ? e : qs(t, e % t);
function Js(e) {
	if (typeof e == "string") return Vs(e) ? e : null;
	if (typeof e != "object" || !e || !Hs(e.of)) return null;
	let { n: t, m: n, of: r } = e;
	if (!Number.isInteger(t) || !Number.isInteger(n) || t < 1 || n < 1 || t > 64 || n > 64) return null;
	let i = n * Ws(r) / t;
	if (i < 40 || i > Rs) return null;
	let a = zs.find((e) => e.ticks === i);
	if (a) return a.size;
	let o = qs(t, n);
	for (t /= o, n /= o; n % 2 == 0 && r !== "1/4";) n /= 2, r = Bs[Bs.indexOf(r) - 1];
	return {
		n: t,
		m: n,
		of: r
	};
}
function Ys(e) {
	return e.length * Ws(e.stepSize);
}
function Xs(e, t) {
	return t.length ?? e.length;
}
function Zs(e, t) {
	return t.stepSize ?? e.stepSize;
}
function Qs(e, t) {
	let { num: n, den: r } = Gs(Zs(e, t));
	return Math.round(Xs(e, t) * n / r);
}
function $s(e, t, n) {
	let r = Zs(e, t), { num: i, den: a } = Gs(r), o = n % Xs(e, t) % 2 == 1 && Us(r) ? Math.round(e.swing * i / a / 2) : 0;
	return Math.round(n * i / a) + o;
}
function ec(e) {
	let t = e.realign;
	return t !== void 0 && Number.isInteger(t) && t >= 1 ? t * Ys(e) : 0;
}
var tc = new RegExp(String.raw`^(\d{1,2}(?:,\d{1,2}){0,${7}}):(\d{1,2})$`);
function nc(e) {
	if (e === "first" || e === "not-first") return e;
	if (typeof e != "string") return null;
	let t = tc.exec(e);
	if (!t) return null;
	let n = Number(t[2]);
	if (n < 1 || n > 8) return null;
	let r = [...new Set(t[1].split(",").map(Number))].filter((e) => e >= 1 && e <= n).sort((e, t) => e - t);
	return r.length === 0 || r.length === n ? null : {
		every: n,
		loops: r
	};
}
function rc(e) {
	return e === null || typeof e == "string" ? e ?? "" : `${e.loops.join(",")}:${e.every}`;
}
function ic(e, t) {
	return e === null ? !0 : e === "first" ? t === 0 : e === "not-first" ? t > 0 : e.loops.includes(t % e.every + 1);
}
var ac = (e, t, n, r) => typeof e == "number" && Number.isFinite(e) ? Math.min(n, Math.max(t, e)) : r;
function oc(e) {
	return typeof e.patternId == "string";
}
function sc(e, t) {
	return t === void 0 ? null : e.patterns?.find((e) => e.id === t) ?? null;
}
var cc = /* @__PURE__ */ new WeakMap();
function lc(e, t, n = 0, r) {
	let i = cc.get(e);
	i || (i = /* @__PURE__ */ new Map(), cc.set(e, i));
	let a = n + t, o = r !== void 0 && (r.from < n || r.to > a), s = o ? r : {
		from: n,
		to: a
	}, c = o ? `${n}:${t}:${s.from}:${s.to}` : n === 0 ? t : `${n}:${t}`, l = i.get(c);
	if (l) return i.delete(c), i.set(c, l), l;
	let u = [];
	if (Ys(e) > 0 && t > 0 && n >= 0) {
		let t = ec(e) || s.to;
		for (let r of e.rows) r.muted || fc(e, r, a, t, n, s, u);
	}
	return u.sort((e, t) => e.tick - t.tick || e.midi - t.midi), i.set(c, u), i.size > 8 && i.delete(i.keys().next().value), u;
}
var uc = /* @__PURE__ */ new WeakSet(), dc = (e) => uc.has(e);
function fc(e, t, n, r, i, a, o) {
	let s = Xs(e, t), { num: c, den: l } = Gs(Zs(e, t));
	if (!Number.isInteger(s) || s < 1 || !(c > 0) || !(l > 0) || Qs(e, t) <= 0) return;
	let u = (n) => $s(e, t, n), d = t.conditions?.map(nc), f = 0;
	if (d && r < a.to) for (; Math.round(f * s * c / l) < r;) f++;
	let p = ac(t.ratchetFade, -1, 1, 0), m = Math.round(ac(t.flamGap, 1, 240, 60)), h = (e, n, r, a) => {
		if (e < i && !(a && e + n > i)) return;
		let s = e >= i ? {
			tick: e - i,
			durationTicks: n,
			midi: t.note,
			velocity: r
		} : {
			tick: 0,
			durationTicks: e + n - i,
			midi: t.note,
			velocity: r
		};
		a && uc.add(s), o.push(s);
	}, g = a.to > n && t.flams ? m + Math.ceil(Ls * c / l) : 0, _ = Math.min(a.to, n + g);
	for (let e = Math.floor(i / r), o = e * r; o < _; e++, o += r) {
		let g = o + r, v = Math.min(g, n), y = Math.min(g, _), b = Math.min(g, a.to), x = Math.max(0, Math.floor((i - o) * l / c) - s - 2);
		for (let r = x; o + Math.round(r * c / l) < y; r++) {
			let g = r % s, _ = t.steps[g] ?? 0;
			if (!(_ > 0) || d && !ic(d[g] ?? null, e * f + Math.floor(r / s))) continue;
			let y = o + u(r), x = ac(t.flams?.[g], 0, 1, 0), S = x > 0 ? a.from : i, C = x > 0 ? b : v;
			if (y >= C) continue;
			let w = y >= S ? S : 0, T = Math.floor(t.holds?.[g] ?? 0), E = T >= 2 ? Math.min(T, s) : 1, D = o + u(r + E), O = Math.round(ac(t.nudges?.[g], -.5, Ls, 0) * c / l), k = D - y - Math.max(0, O), A = Math.max(1, Math.min(k, Math.round(ac(t.ratchets?.[g], 1, 8, 1)))), j = (e) => y + O + Math.round(e * k / A), M = Math.max(w, j(0));
			for (let e = 0; e < A; e++) {
				let t = e === 0 ? M : j(e);
				if (t >= C) break;
				if (e > 0 && t <= M) continue;
				let r = Math.min(1, A > 1 ? _ * (1 - p * e / (A - 1)) : _);
				if (!(r > 0)) continue;
				let i = Math.max(a.from, t - m);
				if (e === 0 && x > 0 && i < t && i < n && h(i, Math.min(t, n) - i, Math.min(1, _ * x), !1), t >= v) continue;
				let o = e + 1;
				for (; o < A && j(o) <= M;) o++;
				h(t, Math.max(1, Math.min(o < A ? j(o) : D, v) - t), r, E >= 2);
			}
		}
	}
}
var pc = /* @__PURE__ */ new WeakMap();
function mc(e) {
	let t = pc.get(e);
	return t === void 0 && (t = e.rows.some((e) => e.flams?.some((e) => e > 0)), pc.set(e, t)), t;
}
var hc = /* @__PURE__ */ new WeakMap();
function gc(e) {
	let t = hc.get(e);
	if (t) return t;
	let n = (e, t, n) => `${e}\n${t}\n${n}`, r = (e) => e.patternOffset ?? 0, i = /* @__PURE__ */ new Map();
	for (let t of e) oc(t) && t.lengthTicks > 0 && i.set(n(t.patternId, t.startTick, r(t)), t);
	let a = /* @__PURE__ */ new Map(), o = /* @__PURE__ */ new Set();
	for (let e of i.values()) {
		let t = i.get(n(e.patternId, e.startTick + e.lengthTicks, r(e) + e.lengthTicks));
		t && (a.set(e, t), o.add(t));
	}
	let s = /* @__PURE__ */ new Map();
	for (let e of a.keys()) {
		if (o.has(e)) continue;
		let t = [e];
		for (let n = a.get(e); n; n = a.get(n)) t.push(n);
		let n = t.at(-1), i = {
			from: r(e),
			to: r(n) + n.lengthTicks
		};
		for (let e of t) s.set(e, i);
	}
	return hc.set(e, s), s;
}
function _c(e, t, n) {
	return n && mc(e) ? gc(n).get(t) : void 0;
}
var vc = [], yc = /* @__PURE__ */ new WeakMap();
function bc(e, t, n) {
	if (!oc(t)) return Ps(t.notes, t);
	let r = sc(e, t.patternId);
	if (!r) return vc;
	let i = _c(r, t, n), a = yc.get(t);
	if (a?.pattern === r && a.run?.from === i?.from && a.run?.to === i?.to) return a.notes;
	let o = lc(r, t.lengthTicks, t.patternOffset ?? 0, i);
	return yc.set(t, {
		pattern: r,
		run: i,
		notes: o
	}), o;
}
//#endregion
//#region src/playback/chase.ts
var xc = .05, Sc = (e, t) => e * 128 + t, Cc = 64, wc = /* @__PURE__ */ new WeakMap();
function Tc(e) {
	let t = wc.get(e);
	if (t) return t;
	let n = /* @__PURE__ */ new Map(), r = [];
	for (let t of [...e.keys()].sort((e, t) => e - t)) {
		let { offs: i, ons: a } = e.get(t);
		for (let e of i) {
			let i = n.get(e);
			i && (r.push({
				...i,
				end: t,
				midi: e
			}), n.delete(e));
		}
		for (let { midi: e, velocity: i } of a) {
			let a = n.get(e);
			a && r.push({
				...a,
				end: t,
				midi: e
			}), n.set(e, {
				start: t,
				velocity: i
			});
		}
	}
	for (let [e, t] of n) r.push({
		...t,
		end: Infinity,
		midi: e
	});
	r.sort((e, t) => e.start - t.start);
	let i = r.reduce((e, t) => Math.max(e, t.end - t.start), 0), a = {
		spans: r,
		starts: r.map((e) => e.start),
		longest: i,
		crossing: /* @__PURE__ */ new Map(),
		sources: null
	};
	return wc.set(e, a), a;
}
function Ec(e, t) {
	let n = 0, r = e.length;
	for (; n < r;) {
		let i = n + r >> 1;
		e[i] < t ? n = i + 1 : r = i;
	}
	return n;
}
function Dc(e, t) {
	let n = Tc(e), r = n.crossing.get(t);
	if (r) return r;
	let { spans: i, starts: a, longest: o } = n, s = [];
	for (let e = Ec(a, t - o); e < i.length && i[e].start < t; e++) i[e].end > t && s.push(i[e]);
	return n.crossing.size >= Cc && n.crossing.clear(), n.crossing.set(t, s), s;
}
function Oc(e, t, n) {
	if (e.sources) return e.sources;
	let r = {
		drawn: /* @__PURE__ */ new Set(),
		held: /* @__PURE__ */ new Set()
	};
	for (let e of t) {
		let i = oc(e);
		for (let a of bc(n, e, t)) {
			let t = Sc(Math.round(e.startTick + a.tick), a.midi);
			i ? dc(a) && r.held.add(t) : r.drawn.add(t);
		}
	}
	return e.sources = r, r;
}
function kc(e, t, n, r, i) {
	let a = Dc(e, i);
	if (a.length === 0) return a;
	let { drawn: o, held: s } = Oc(Tc(e), t, n), c = ir(r);
	return a.filter((e) => {
		let t = Sc(e.start, e.midi);
		return s.has(t) || !c && o.has(t);
	});
}
//#endregion
//#region src/playback/events.ts
function Ac(e) {
	return Number.isFinite(e) ? Math.min(1, Math.max(0, e)) : 1;
}
function jc(e, t) {
	let n = [];
	for (let r of e.clips) {
		if (!Number.isFinite(r.startTick) || !(r.lengthTicks > 0)) continue;
		let i = Math.round(r.startTick + r.lengthTicks);
		for (let a of bc(t, r, e.clips)) {
			if (!Number.isFinite(a.midi) || !(a.durationTicks > 0) || !(a.tick >= 0 && a.tick < r.lengthTicks)) continue;
			let e = Math.round(r.startTick + a.tick), t = Math.min(Math.round(r.startTick + a.tick + a.durationTicks), i);
			if (e < 0 || t <= e) continue;
			let o = {
				start: e,
				end: t,
				midi: a.midi,
				velocity: Ac(a.velocity)
			};
			a.keyRoot !== void 0 && (o.keyRoot = a.keyRoot), n.push(o);
		}
	}
	return n;
}
function Mc(e) {
	e.sort((e, t) => e.start - t.start || e.midi - t.midi || t.end - e.end);
	let t = /* @__PURE__ */ new Map(), n = [];
	for (let r of e) {
		let e = t.get(r.midi);
		if (e && e.end > r.start) {
			if (e.start === r.start) {
				e.end = Math.max(e.end, r.end), e.velocity = Math.max(e.velocity, r.velocity), r.keyRoot === void 0 && delete e.keyRoot;
				continue;
			}
			e.end = r.start;
		}
		t.set(r.midi, r), n.push(r);
	}
	return n;
}
function Nc(e, t = {}) {
	let n = [];
	for (let r of Mc(jc(e, t))) n.push({
		tick: r.start,
		kind: "on",
		midi: r.midi,
		velocity: r.velocity,
		...r.keyRoot !== void 0 && { keyRoot: r.keyRoot }
	}), n.push({
		tick: r.end,
		kind: "off",
		midi: r.midi,
		velocity: 0
	});
	let r = (e) => e.kind === "off" ? 0 : 1;
	return n.sort((e, t) => e.tick - t.tick || r(e) - r(t) || e.midi - t.midi);
}
function Pc(e) {
	let t = /* @__PURE__ */ new Map();
	for (let n of e) {
		let e = t.get(n.tick);
		e || (e = {
			offs: [],
			ons: []
		}, t.set(n.tick, e)), n.kind === "off" ? e.offs.push(n.midi) : e.ons.push(n.keyRoot === void 0 ? {
			midi: n.midi,
			velocity: n.velocity
		} : {
			midi: n.midi,
			velocity: n.velocity,
			keyRoot: n.keyRoot
		});
	}
	return t;
}
function Fc(e) {
	let t = /* @__PURE__ */ new Map(), n = 0;
	for (let r of [...e.keys()].sort((e, t) => e - t)) {
		let i = e.get(r).ons;
		if (i.length === 0) continue;
		let a = /* @__PURE__ */ new Map();
		for (let e of [...new Set(i.map((e) => e.midi))].sort((e, t) => e - t)) a.set(e, n++);
		t.set(r, a);
	}
	return t;
}
var Ic = 60;
function Lc(e) {
	let t = /* @__PURE__ */ new Map(), n = -1, r = -Infinity;
	for (let i of [...e.keys()].sort((e, t) => e - t)) e.get(i).ons.length !== 0 && (i - r >= Ic && (n++, r = i), t.set(i, n));
	return t;
}
//#endregion
//#region src/playback/conductor.ts
function Rc(e, t) {
	let n = null, r = null, i = [], a = /* @__PURE__ */ new Set(), o = null, s = !1, c = null, l = null, u = 0, d = () => o === null || !n ? 1 : o / n.bpm, f = (e) => o === null || !n ? e : e === n.bpm ? o : e * (o / n.bpm), p = (n, r) => {
		n !== c && (e.setTempoAt(n, r), c = n, u++, t());
	}, m = (n, r, i, a) => {
		e.rampTempo(n, r, i, a), c = null, u++, t();
	}, h = (e, t) => {
		if (s || !r) return;
		l = {
			tick: e,
			time: t
		}, p(f(r.bpmAt(e)), t);
		let n = r.changeAt(e);
		n.glideTo !== void 0 && e < n.endTick && m(f(n.glideTo), r.secondsBetween(e, n.endTick) / d(), t, "exponential");
	};
	return {
		get revision() {
			return u;
		},
		get ticks() {
			return i;
		},
		rate: d,
		load(e) {
			let t = !n || !e || e.id !== n.id || e.bpm !== n.bpm || e.tempoChanges !== n.tempoChanges;
			return n = e, t ? (r = e && Number.isFinite(e.bpm) && e.bpm > 0 ? Bo(e) : null, i = r ? r.segments.slice(1).map((e) => e.tick) : [], a = new Set(i), o = null, l = null, !0) : !1;
		},
		reach(e, t) {
			!a.has(e) || l?.tick === e && l.time === t || h(e, t);
		},
		relocate(e, t) {
			i.length > 0 && h(e, t);
		},
		assert: h,
		setRule(t, n, i, a = 0) {
			if (o = t !== null && Number.isFinite(t) && t > 0 ? t : null, s || !r) return;
			if (a <= 0) return h(n, i);
			m(f(r.bpmAt(n)), a, i, "exponential");
			let c = r.changeAt(n);
			if (c.glideTo === void 0) return;
			let l = i + a;
			for (let t = 0; t < 2; t++) m(f(r.bpmAt(e.ticksAt(l))), a, i, "exponential");
			let u = e.ticksAt(l);
			u < c.endTick && m(f(c.glideTo), r.secondsBetween(u, c.endTick) / d(), l, "exponential");
		},
		slump(e, t, n) {
			s = !0, m(e, t, n, "linear");
		},
		release(t, n) {
			s = !1, e.cancelTempo(n), c = null, o = null, h(t, n);
		}
	};
}
//#endregion
//#region src/playback/patch-sync.ts
function zc(e, t) {
	if (e.kit === t.kit) return !0;
	let n = e.kit?.pads, r = t.kit?.pads;
	return !n || !r || n.length !== r.length || e.kit?.home !== t.kit?.home ? !1 : n.every((e, t) => {
		let n = r[t];
		return e.note === n.note && e.pitch === n.pitch && e.choke === n.choke && e.follow === n.follow && e.layers.length === n.layers.length && e.layers.every((e, t) => e === n.layers[t]);
	});
}
function Bc(e, t) {
	return e.id === t.id && zc(e, t) && e.layers.length === t.layers.length && e.layers.every((e, n) => {
		let r = t.layers[n];
		return e.voiceType === r.voiceType && e.polyphony === r.polyphony;
	});
}
function Vc(e, t, n) {
	let r = null, i = null, a = !1, o, s = (e, t) => {
		n ? n(e, t) : console.error(e, t);
	}, c = () => {
		let e = r;
		r = null;
		try {
			e?.handle.dispose();
		} catch (e) {
			s("An instrument could not be shut down cleanly.", e);
		}
	}, l = (e, t) => {
		let n = e.patch;
		e.patch = t;
		try {
			t.layers.forEach((t, r) => {
				let i = n.layers[r];
				if (t === i) return;
				t.volume !== i.volume && e.handle.setLayerVolume(r, t.volume);
				let a = [];
				for (let [e, n] of Object.entries(t.params)) n !== i.params[e] && a.push([e, n]);
				for (let e of Object.keys(i.params)) {
					let n = e in t.params ? void 0 : Ne(t.voiceType, e);
					n && a.push([e, n.default]);
				}
				if (a.length > 1 && e.handle.setParams) e.handle.setParams(r, a);
				else for (let [t, n] of a) e.handle.setParam(r, t, n);
			}), t.effects !== n.effects && e.handle.setEffects(t.effects ?? []), t.lfos !== n.lfos && e.handle.setLfos(t.lfos ?? []), t.repeat !== n.repeat && e.handle.setRepeat?.(t.repeat);
		} catch (e) {
			s(`A change to "${t.name}" could not be applied.`, e);
		}
	};
	return {
		update(n) {
			if (!a) {
				if (!n) {
					i = null, c();
					return;
				}
				if (r && Bc(r.patch, n)) {
					r.patch !== n && l(r, n);
					return;
				}
				if (r || n !== i) {
					c();
					try {
						r = {
							patch: n,
							handle: e.createInstrument(t, n, { bpm: o })
						}, i = null;
					} catch (e) {
						i = n, s(`Could not build "${n.name}".`, e);
					}
				}
			}
		},
		handle() {
			return r?.handle ?? null;
		},
		setTempo(e) {
			if (!(a || !Number.isFinite(e) || e <= 0)) {
				o = e;
				try {
					r?.handle.setTempo(e);
				} catch (e) {
					s("An instrument could not follow the tempo.", e);
				}
			}
		},
		dispose() {
			a || (a = !0, i = null, c());
		}
	};
}
//#endregion
//#region src/playback/song-player.ts
var Hc = .5, Uc = 1, Wc = 4, Gc = 4, Kc = .25, qc = 10, Jc = .25, Yc = 4, Xc = .05, Zc = .05, Qc = 256, $c = (e, t) => e.t0 + (t - e.k0) / (e.k1 - e.k0) * (e.t1 - e.t0);
function el(e, t) {
	let n = Ec(e, t);
	return e[e[n] === t ? n + 1 : n] ?? Infinity;
}
var tl = /* @__PURE__ */ new WeakMap();
function nl(e, t, n) {
	let r = tl.get(e);
	return r || (r = {
		notes: Fc(e),
		attacks: Lc(e)
	}, tl.set(e, r)), {
		ordinal: r.notes.get(t)?.get(n),
		attackOrdinal: r.attacks.get(t)
	};
}
function rl(e, t, n, r, i) {
	if (!e || !t.source?.kit) return {};
	let a = i === void 0 ? $o(e, n)?.root : i;
	return a == null ? {} : { tonic: ((a + r) % 12 + 12) % 12 };
}
var il = 1e-6;
function al(e, t, n, r, i) {
	let a = as(e), o = Bo(e), s = o.secondsAt(t), c = Number.isFinite(i) && i > 0 ? i : 1;
	return {
		time: n,
		beat: (t - a.barStart(a.barAt(t).bar)) / 960,
		bpm: r,
		next(e, t) {
			let r = o.tickAtSeconds(s + (e - n) * c) + il, i = a.barAt(r).bar, l = a.barStart(i), u = t * 960, d = Math.min(l + (Math.floor((r - l) / u) + 1) * u, a.barStart(i + 1));
			return n + (o.secondsAt(d) - s) / c;
		}
	};
}
var ol = .02, sl = .1;
function cl(e, t) {
	if (t === void 0 || !Number.isFinite(t)) return e;
	let n = Math.max(1, Math.round(t));
	return e.layers.every((e) => e.polyphony <= n) ? e : {
		...e,
		layers: e.layers.map((e) => e.polyphony <= n ? e : {
			...e,
			polyphony: n
		})
	};
}
function ll(e) {
	if (!e.enabled) return null;
	let t = Math.max(0, Math.round(e.startTick)), n = Math.round(e.endTick);
	return Number.isFinite(t) && Number.isFinite(n) && n > t ? {
		start: t,
		end: n
	} : null;
}
function ul(e, t) {
	return e.enabled === t.enabled && e.startTick === t.startTick && e.endTick === t.endTick;
}
function dl(e) {
	return Number.isFinite(e) ? Math.max(0, Math.round(e)) : 0;
}
function fl(e, t = {}) {
	let n = t.transport === void 0, r = t.transport ?? e.createTransport(), i = t.destination ?? e.destination, a = (e, n) => {
		try {
			t.onError ? t.onError(e, n) : console.error(e, n);
		} catch {}
	}, o = null, s = null, c = /* @__PURE__ */ new Map(), l = /* @__PURE__ */ new Map(), u = 0, d = /* @__PURE__ */ new Map(), f = /* @__PURE__ */ new Map(), p = 0, m = "stopped", h = 0, g = 0, _ = !1, v = !1, y = !1, b = 0, x = /* @__PURE__ */ new Set(), S = /* @__PURE__ */ new Map(), C = 0, w = /* @__PURE__ */ new Map(), T = 0, E = () => {
		for (let e of [...x]) try {
			e(m);
		} catch (e) {
			a("A playback listener failed.", e);
		}
	}, D = (e) => {
		m !== e && (m = e, E());
	}, O = (e) => {
		v || (v = !0, a("An instrument failed while playing. Some notes may be missing.", e));
	}, k = !1, A = (e) => {
		k || (k = !0, a("A game rule could not be applied.", e));
	}, j = (e, t, n) => {
		let i = r.immediate();
		n !== null && (e.fadeEnd = n > 0 ? i + n : 0), e.gainTarget = t, e.channel.gain.rampTo(t, Math.max(ol, n ?? e.fadeEnd - i), i);
	}, M = () => {
		let e = r.tempo();
		if (!(e === u || !Number.isFinite(e) || e <= 0)) {
			u = e;
			for (let t of c.values()) t.instrument.setTempo(e);
			for (let { channel: t } of l.values()) t.setTempo(e);
		}
	}, N = Rc(r, () => M()), P = (e) => {
		b++, e.held.clear();
		try {
			e.instrument.handle()?.releaseAll();
		} catch (e) {
			O(e);
		}
	}, F = (e, t, n) => {
		let r = e.instrument.handle(), i = [...e.held.values()];
		e.held.clear();
		for (let e of i) try {
			r?.noteOff(e, t);
		} catch (e) {
			if (O(e), b !== n) return !1;
		}
		return !0;
	}, I = () => {
		for (let e of c.values()) P(e);
	}, L = (e) => us(e.track, e.source), R = !1, z = (e, t, n, r, i, a) => {
		i !== "game" && (R = !0);
		try {
			e.instrument.handle()?.bendPitch?.(t, n, r, i, a);
		} catch (e) {
			O(e);
		}
	}, ee = {
		glide: [],
		wheel: []
	}, B = (e, t, n, i, a) => {
		if (Number.isFinite(i) && t.length > 0) {
			let o = r.immediate(), s = ee[e].filter((e) => e.time < i), c = 0;
			for (let e = 0; e < s.length; e++) s[e].time <= o && (c = e);
			ee[e] = [...s.slice(c), {
				cents: t,
				seconds: n,
				time: i,
				from: a
			}];
		}
		for (let r of c.values()) L(r) && z(r, t, n, i, e, a);
	}, te = (e, t) => {
		for (let n of ["glide", "wheel"]) {
			let r = ee[n];
			for (let i = 0; i < r.length; i++) {
				let a = r[i];
				if (a.time > t) {
					z(e, a.cents, a.seconds, a.time, n, a.from);
					continue;
				}
				if ((r[i + 1]?.time ?? Infinity) <= t) continue;
				let o = Number.isFinite(a.seconds) ? Math.max(0, a.seconds) : 0, s = a.cents[a.cents.length - 1] ?? 0;
				if (o === 0 || t >= a.time + o) {
					s !== 0 && z(e, [s], 0, t, n);
					continue;
				}
				let c = o / a.cents.length, l = Math.min(a.cents.length - 1, Math.floor((t - a.time) / c)), u = a.time + l * c, d = l === 0 ? a.from !== void 0 && Number.isFinite(a.from) ? a.from : 0 : a.cents[l - 1], f = a.cents[l];
				z(e, [f], u + c - t, t, n, d + (f - d) * (t - u) / c), l < a.cents.length - 1 && z(e, a.cents.slice(l + 1), c * (a.cents.length - 1 - l), u + c, n, f);
			}
		}
	}, ne = (e, t) => {
		R && (z(e, [0], 0, t, "glide"), z(e, [0], 0, t, "wheel"));
	}, re = (e) => {
		if (ee.glide = [], ee.wheel = [], R) {
			for (let t of c.values()) ne(t, e);
			R = !1;
		}
	}, ie = (e, t, n = !0) => {
		if (!o?.glides?.length) return;
		let r = Bo(o), i = N.rate(), a = ds(o.glides, e, (t) => r.secondsBetween(t, e) / i);
		a ? B("glide", [0], a.rise, t, a.depth) : n && R && B("glide", [0], 0, t);
	}, ae = () => {
		r.isRunning() && r.stop(r.now());
	}, oe = -Infinity, se = -1, ce = -Infinity, le = -Infinity, ue = !1, de = -Infinity, fe = !1, pe = -Infinity, me = (e) => {
		oe = Math.min(oe, e);
	}, V = (e) => {
		let t = o ? ll(o.loop) : null;
		_ = t !== null && e < t.end, r.setLoop(t && _ ? {
			startTick: t.start,
			endTick: t.end
		} : null), me(r.now());
	}, he = (e, t, n, r, i, a) => {
		let o = N.rate(), s = t ? e.secondsAt(t.end) : Infinity, c = r, l = e.secondsAt(i), u = r, d = i;
		for (; u < a && n.length < Qc;) {
			let r = Math.min(a, u + Zc), i = l + (r - c) * o;
			if (t && i >= s) {
				let r = c + (s - l) / o;
				t.end > d && n.push({
					t0: u,
					t1: r,
					k0: d,
					k1: t.end
				}), c = u = r, l = e.secondsAt(t.start), d = t.start;
				continue;
			}
			let f = e.tickAtSeconds(i);
			f > d && n.push({
				t0: u,
				t1: r,
				k0: d,
				k1: f
			}), u = r, d = f;
		}
	}, ge = (e, t) => {
		let n = o && _ ? ll(o.loop) : null, i = o && N.ticks.length > 0 && !ue && e >= de ? Bo(o) : null, a = [], s = e, c = r.ticksAt(e), l;
		for (; s < t;) {
			let e = Math.min(t, s + Zc), o = r.ticksAt(e);
			if (i && s >= pe && (l ??= el(N.ticks, c), o >= l || o < c && n)) return he(i, n, a, s, c, t), a;
			if (o > c) a.push({
				t0: s,
				t1: e,
				k0: c,
				k1: o
			});
			else if (o < c && n) {
				let t = Math.max(0, n.end - c), r = Math.max(0, o - n.start), i = s + (e - s) * (t + r > 0 ? t / (t + r) : 0);
				n.end > c && a.push({
					t0: s,
					t1: i,
					k0: c,
					k1: n.end
				}), o > n.start && a.push({
					t0: i,
					t1: e,
					k0: n.start,
					k1: o
				});
			}
			s = e, c = o;
		}
		return a;
	}, _e = (e, t, n) => {
		if (!o || t <= 0) return [];
		let r = kc(e.table, ze(e.track, e.patternSwap), o, e.source, t);
		if (r.length === 0) return r;
		let i = Bo(o), a = N.rate();
		return r.filter((e) => {
			let r = n && e.start < n.end ? Math.min(e.end, n.end) : e.end;
			return i.secondsBetween(t, r) / a >= xc;
		});
	}, ve = (e, t, n, r, i = !1) => {
		let a = o && _ ? ll(o.loop) : null, s = t.at(-1)?.t1 ?? n, c = /* @__PURE__ */ new Map(), l = (e, n) => {
			let r = a && e.start < a.end ? Math.min(e.end, a.end) : e.end;
			for (let i = n; i < t.length; i++) {
				let a = t[i];
				if (i > n && a.k0 <= e.start) break;
				if (r >= a.k0 && r <= a.k1) return $c(a, r);
			}
			return s;
		};
		for (let o of e) {
			let { spans: e, starts: s, longest: u } = Tc(o.table), d = o.pitched ? C : 0, f = [], p = t[0];
			if (i && p) for (let t = Ec(s, p.k0 - u); t < e.length && e[t].start < p.k0; t++) {
				let n = e[t], r = n.midi + d;
				n.end > p.k0 && r >= 0 && r <= 127 && f.push({
					midi: r,
					at: p.t0 - Xc,
					end: l(n, 0)
				});
			}
			let m = null;
			t.forEach((i, c) => {
				if (a && c > 0 && i.k0 === a.start && t[c - 1].k1 > i.k0 && i.t0 >= n) {
					m ??= _e(o, a.start, a);
					for (let e of m) {
						let t = e.midi + d;
						if (!(t < 0 || t > 127) && (f.push({
							midi: t,
							at: i.t0,
							end: l(e, c)
						}), r)) return;
					}
				}
				for (let t = Ec(s, Math.ceil(i.k0)); t < e.length && e[t].start < i.k1; t++) {
					let a = e[t], o = $c(i, a.start);
					if (o < n) continue;
					let s = a.midi + d;
					if (!(s < 0 || s > 127) && (f.push({
						midi: s,
						at: o,
						end: l(a, c)
					}), r)) break;
				}
			}), f.length > 0 && c.set(o, f);
		}
		return c;
	}, ye = () => {
		if (m !== "playing" || !o) return;
		let e = [...c.values()].filter((e) => e.instrument.handle()?.prepare);
		if (e.length === 0) return;
		let t = r.immediate(), n = r.now();
		N.revision !== se && (se = N.revision, me(n));
		for (let t of e) {
			let e = t.instrument.handle();
			(t.plannedFor?.handle !== e || t.plannedFor.table !== t.table) && (t.plannedFor = {
				handle: e,
				table: t.table
			}, me(n));
		}
		let i = Math.max(n - Xc, oe), a = t + Hc, s = a + Jc * 3, l = ve(e, ge(t, s + Kc), i, !0), u = Math.min(Infinity, ...[...l.values()].map((e) => Math.min(...e.map((e) => e.at)))), d = null, f = () => d ??= ve(e, ge(t, Math.max(a, u) + Wc), t, !1, !0), p = s + Kc;
		if (t - ce >= Gc && (u === Infinity || H(f(), u, p, { dryRun: !0 }) === 0) && (ce = t, u !== Infinity && H(f(), u, p, { hold: !0 }), e[0].instrument.handle().prepare([], t, { sleep: !0 })), u > s) return;
		if (u > a) {
			be(f(), u);
			return;
		}
		if (fe && t - le < Jc && H(f(), u, n + Xc, { dryRun: !0 }) === 0 || (fe = !1, t - le < Jc && le + Jc < u - (n - t) - Xc)) return;
		let h = [...f().values()].flatMap((e) => e.map((e) => e.at)).sort((e, t) => e - t), g = i;
		for (let e of h) if (!(e < g)) {
			if (e > a) break;
			g = e + Uc;
		}
		oe = g;
		let _ = g - Uc + Wc, v = 0;
		for (let [e, t] of f()) {
			let n = t.filter((e) => e.at < _);
			n.length > 0 && (v += e.instrument.handle().prepare(n, g));
		}
		v > 0 && (ce = le = t);
	}, H = (e, t, n, r = {}) => {
		let i = 0;
		for (let [a, o] of e) {
			let e = o.filter((e) => e.at < t + Wc);
			e.length > 0 && (i += a.instrument.handle().prepare(e, n, r));
		}
		return i;
	}, be = (e, t) => {
		let n = r.immediate();
		if (n - le < Jc) return;
		let i = t + Uc, a = [...e].map(([e, n]) => {
			let r = n.filter((e) => e.at < t + Wc);
			return {
				handle: e.instrument.handle(),
				kept: r,
				voices: e.instrument.handle().prepare(r, i, { dryRun: !0 })
			};
		}), o = a.reduce((e, t) => e + t.voices, 0), s = Math.min(Yc, Math.ceil(o / qc));
		if (s <= 1 || n < t - Hc - Jc * (s - 1) - Xc) return;
		let c = qc, l = 0;
		for (let e of a) e.voices === 0 || l > 0 && e.voices > c || (l += e.handle.prepare(e.kept, i), c -= e.voices);
		l > 0 && (ce = le = n);
	}, xe = r.setInterval(() => {
		try {
			ye();
		} catch (e) {
			O(e);
		}
	}, Xc), Se = () => r.ticksAt(r.now()), U = null, Ce = () => U ?? (m === "playing" ? Se() : m === "paused" ? g : h), we = (e, t) => {
		let n = w.get(e);
		if (!n) return !0;
		let r = T;
		for (let i of n) {
			if (i.canceled) continue;
			let n = w.get(e)?.filter((e) => e !== i) ?? [];
			n.length > 0 ? w.set(e, n) : w.delete(e);
			try {
				i.action(t);
			} catch (e) {
				A(e);
			}
			if (r !== T || m !== "playing") return !1;
		}
		return !0;
	}, Te = (e, t) => {
		if (!o || t < r.immediate() - sl) return;
		let n = _ ? ll(o.loop) : null, i = b, a;
		for (let r of [...c.values()]) {
			let s = r.instrument.handle();
			if (!s) continue;
			let c = r.pitched ? C : 0;
			for (let { start: l, midi: d, velocity: f } of _e(r, e, n)) {
				let n = d + c;
				if (!(n < 0 || n > 127)) try {
					r.held.set(d, n), a ??= al(o, e, t, u, N.rate()), s.noteOn(n, f, t, {
						key: l,
						...nl(r.table, l, d),
						...rl(o, r, l, C),
						grid: a
					});
				} catch (e) {
					if (O(e), b !== i) return;
				}
			}
		}
	}, Ee = (e, t) => {
		if (m !== "playing") return;
		let n = N.revision === se;
		N.reach(e, t), n && r.immediate() - le < Jc && (se = N.revision), M();
		let i = U;
		U = e;
		let a;
		try {
			a = we(e, t);
		} finally {
			U = i;
		}
		if (!a) return;
		let s = b, l = t < r.immediate() - sl, d = l ? void 0 : f.get(e);
		d && B("glide", [0], d.rise, t, d.depth);
		let h;
		for (let n of [...c.values()]) {
			let r = n.table.get(e), i = r && n.instrument.handle();
			if (!r || !i) continue;
			for (let e of r.offs) {
				let r = n.held.get(e);
				if (r !== void 0) {
					n.held.delete(e);
					try {
						i.noteOff(r, t);
					} catch (e) {
						if (O(e), b !== s) return;
					}
				}
			}
			let a = n.pitched ? C : 0;
			for (let { midi: c, velocity: d, keyRoot: f } of r.ons) try {
				let r = n.held.get(c);
				if (r !== void 0 && (n.held.delete(c), i.noteOff(r, t)), l) continue;
				let s = c + a;
				if (s < 0 || s > 127) continue;
				n.held.set(c, s), h ??= o ? al(o, e, t, u, N.rate()) : void 0, i.noteOn(s, d, t, {
					key: e,
					...nl(n.table, e, c),
					...rl(o, n, e, C, f),
					...h ? { grid: h } : {}
				});
			} catch (e) {
				if (O(e), b !== s) return;
			}
		}
		e === p && !_ && Oe(t);
	}, De = (e, t = () => !0) => {
		if (w.size === 0) return;
		let n = [];
		for (let [e, r] of w) t(e) && (n.push(...r), w.delete(e));
		for (let { action: t, drop: r, onDrop: i, canceled: a } of n) if (!a) {
			if (r) {
				try {
					i?.();
				} catch (e) {
					A(e);
				}
				continue;
			}
			try {
				t(e);
			} catch (e) {
				A(e);
			}
		}
	}, Oe = (e) => {
		m = "stopped", T++;
		let t = ++b;
		for (let n of [...c.values()]) if (!F(n, e, t)) return;
		re(e);
		try {
			r.stop(e);
		} catch (e) {
			a("The Transport could not be stopped.", e);
		}
		De(e), E();
	}, ke = r.onLoop((e) => {
		if (m !== "playing") return;
		let t = o && _ ? ll(o.loop) : null;
		t && N.relocate(t.start, e);
		let n = b;
		for (let t of [...c.values()]) if (!F(t, e, n)) return;
		t && (ie(t.start, e, !1), Te(t.start, e));
	}), Ae = (e) => {
		let t = o ? ll(o.loop) : null;
		if (!o || (!t || e >= t.end) && e >= p) return !1;
		m === "playing" && I(), b++, T++, De(r.immediate()), V(e);
		let n = r.now();
		return r.isRunning() && r.stop(n), ie(e, n), r.start(n, e), N.relocate(e, n), pe = n, oe = -Infinity, v = !1, !0;
	}, je = () => {
		let e = /* @__PURE__ */ new Set();
		for (let t of c.values()) for (let n of t.table.keys()) e.add(n);
		p > 0 && e.add(p);
		for (let t of w.keys()) e.add(t);
		for (let t of N.ticks) e.add(t);
		for (let t of f.keys()) e.add(t);
		for (let [t, n] of d) e.has(t) || (r.clearTick(n), d.delete(t));
		for (let t of e) d.has(t) || d.set(t, r.scheduleTick(t, (e) => Ee(t, e)));
	}, Me = (e) => e === null ? null : s?.find((t) => t.id === e) ?? null, Ne = (e) => {
		let t = S.get(e.id)?.instrumentId;
		return t !== void 0 && Me(t) ? t : e.instrumentId;
	}, Pe = (e) => {
		let t = Me(Ne(e.track)), n = e.track.voiceLimit, i = S.get(e.track.id)?.knobs;
		if (t === e.source && n === e.limit && i === e.knobs) return;
		e.source = t, e.limit = n, e.knobs = i, e.pitched = t !== null && !t.kit;
		let a = t ? cl(t, n) : null;
		if (a && i) for (let [e, t] of Object.entries(i)) a = Ss(a, e, t);
		let o = e.instrument.handle();
		e.instrument.update(a), e.instrument.handle() !== o && (e.held.clear(), L(e) && te(e, r.immediate()));
	}, Fe = (e) => {
		let t = S.get(e.id);
		if (!t || t.volumeDb === void 0 && t.pan === void 0 && !t.sends) return e;
		let n = { ...e };
		return t.volumeDb !== void 0 && Number.isFinite(t.volumeDb) && (n.volume = t.volumeDb), t.pan !== void 0 && (n.pan = t.pan), t.sends && (n.sends = {
			...e.sends,
			...t.sends
		}), n;
	}, Ie = (e) => {
		let t = S.get(e)?.gainScale;
		return t === void 0 || !Number.isFinite(t) ? 1 : Math.min(1, Math.max(0, t));
	}, Le = (e) => {
		let t = za(e.map(Fe));
		for (let [e, n] of t) t.set(e, n * Ie(e));
		return t;
	}, Re = (e) => {
		let t = S.get(e.id)?.patternId;
		return t !== void 0 && o?.patterns?.some((e) => e.id === t) ? t : void 0;
	}, ze = (e, t) => t === void 0 ? e.clips : e.clips.map((e) => e.patternId === void 0 ? e : {
		...e,
		patternId: t
	}), Be = (e) => {
		let t = Re(e);
		return {
			table: Pc(Nc(t === void 0 ? e : {
				...e,
				clips: ze(e, t)
			}, o ?? {})),
			swap: t
		};
	}, Ve = (t, n) => {
		let o = La(Fe(t).pan), s = e.createTrack(i, {
			gain: n,
			pan: o
		}, a), c = Vc(e, s.input, a);
		r.tempo() > 0 && c.setTempo(r.tempo());
		let l = {
			track: t,
			channel: s,
			gainTarget: n,
			fadeEnd: 0,
			panTarget: o,
			instrument: c,
			source: null,
			limit: void 0,
			table: /* @__PURE__ */ new Map(),
			held: /* @__PURE__ */ new Map(),
			knobs: void 0,
			pitched: !1,
			patternSwap: void 0,
			plannedFor: null
		};
		return {table: l.table, swap: l.patternSwap} = Be(t), Pe(l), l;
	}, He = (e) => {
		P(e), e.instrument.dispose(), e.channel.dispose();
	}, Ue = (e) => {
		for (let t of c.values()) t.channel.dropSend(e.channel);
		e.channel.dispose();
	}, We = () => {
		for (let e of c.values()) He(e);
		c.clear();
		for (let e of l.values()) Ue(e);
		l.clear();
		for (let e of d.values()) r.clearTick(e);
		d.clear(), p = 0;
	}, W = (t) => {
		let n = fa(t), o = new Set(n.map((e) => e.id));
		for (let [e, t] of l) o.has(e) || (Ue(t), l.delete(e));
		for (let o of n) {
			let n = l.get(o.id);
			if (n) {
				n.bus !== o && n.channel.update(o), n.bus = o;
				continue;
			}
			t.tracks.some((e) => Ra(Fe(e).sends?.[o.id]) > 0) && l.set(o.id, {
				bus: o,
				channel: e.createBus(o, i, r.tempo(), a)
			});
		}
	}, Ge = (e, t) => {
		let n = La(t.pan);
		n !== e.panTarget && (e.panTarget = n, e.channel.pan.rampTo(n, ol, r.immediate()));
		for (let [n, i] of l) e.channel.setSend(i.channel, Ra(t.sends?.[n]), ol, r.immediate());
	}, Ke = () => {
		m = "stopped", b++, T++, I(), re(r.immediate()), ae(), De(r.immediate()), E();
	}, qe = (e) => {
		if (m !== "playing" || e.held.size === 0) {
			P(e);
			return;
		}
		let t = Se(), n = /* @__PURE__ */ new Set();
		for (let [r, i] of e.table) if (r >= t || _) for (let e of i.offs) n.add(e);
		let i = r.immediate(), a = e.instrument.handle();
		for (let [t, r] of [...e.held]) if (!n.has(t)) {
			e.held.delete(t);
			try {
				a?.noteOff(r, i);
			} catch (e) {
				O(e);
			}
		}
	}, Je = (e, t) => {
		let n = o, i = t !== s;
		if (s = t, (!e || !n || e.id !== n.id) && (m !== "stopped" && Ke(), De(r.immediate()), We(), k = !1, h = 0, g = 0), o = e, !e) return;
		let a = N.ticks;
		if (N.load(e) && N.assert(Ce(), r.immediate()), !n || n.timeSignature !== e.timeSignature) {
			let { beats: t, unit: n } = e.timeSignature;
			t > 0 && n > 0 && r.setTimeSignature(t, n);
		}
		let l = Le(e.tracks), u = !1, d = /* @__PURE__ */ new Set();
		for (let t of e.tracks) {
			if (d.has(t.id)) continue;
			d.add(t.id);
			let a = c.get(t.id);
			if (!a) {
				c.set(t.id, Ve(t, l.get(t.id) ?? 0)), u = !0;
				continue;
			}
			let o = n !== null && n.patterns !== e.patterns && t.clips.some(oc), s = t.clips !== a.track.clips || o, f = i || t.instrumentId !== a.track.instrumentId || t.voiceLimit !== a.track.voiceLimit, p = L(a);
			a.track = t, s && ({table: a.table, swap: a.patternSwap} = Be(t), qe(a), u = !0), f && Pe(a), p && !L(a) && ne(a, r.immediate());
		}
		for (let [e, t] of c) d.has(e) || (He(t), c.delete(e), u = !0);
		W(e);
		for (let [e, t] of c) {
			Ge(t, Fe(t.track));
			let n = l.get(e) ?? 0;
			n !== t.gainTarget && j(t, n, null);
		}
		M(), (!n || n.glides !== e.glides) && (f = new Map((e.glides ?? []).map((e) => [e.tick, e])), u = !0);
		let v = dl(ga(e));
		v !== p && (p = v, u = !0), N.ticks !== a && (u = !0), u && je(), m === "playing" && (n && !ul(n.loop, e.loop) && V(Se()), !_ && Se() >= p && Ke());
	}, Ye = () => r.ticksAt(r.immediate());
	return {
		setSong(e, t) {
			if (!(y || e === o && t === s)) try {
				Je(e, t);
			} catch (e) {
				a("The song could not be loaded for playback.", e);
			}
		},
		play() {
			if (y || m === "playing") return;
			M();
			let e = m === "paused" ? g : h;
			if (!Ae(e)) return;
			let t = T;
			D("playing"), t === T && Te(e, pe);
			try {
				ye();
			} catch (e) {
				O(e);
			}
		},
		pause() {
			y || m !== "playing" || (g = dl(Ye()), m = "paused", b++, T++, I(), re(r.immediate()), ae(), De(r.immediate()), E());
		},
		stop() {
			y || m === "stopped" || Ke();
		},
		seek(e) {
			if (y) return;
			let t = dl(e);
			if (h = t, g = t, m !== "playing") return;
			let n = T;
			De(r.immediate()), n === T && m === "playing" && (Ae(t) ? Te(t, pe) : Ke());
		},
		getCursorTick: () => h,
		getPositionTicks() {
			return m === "playing" ? Ye() : m === "paused" ? g : h;
		},
		getState: () => m,
		liveGrid() {
			if (m !== "playing" || !o) return null;
			let e = r.immediate();
			return al(o, r.ticksAt(e), e, r.tempo(), N.rate());
		},
		voiceStats() {
			let e = {};
			for (let [t, n] of c) e[t] = n.instrument.handle()?.voiceStats() ?? {
				active: 0,
				steals: 0
			};
			return e;
		},
		refreshTempo() {
			y || M();
		},
		setTempoRule(e, t = {}) {
			if (y) return;
			let n = t.time ?? r.immediate(), i = t.glideSeconds ?? 0;
			de = i > 0 ? n + i : -Infinity, fe = N.ticks.length > 0, N.setRule(e, Ce(), n, i);
		},
		tempoRate: () => N.rate(),
		slumpTempo(e, t, n) {
			y || (ue = !0, N.slump(e, t, n));
		},
		releaseTempo() {
			y || (ue = !1, de = -Infinity, N.release(Ce(), r.immediate()));
		},
		setTrackControl(e, t) {
			if (y) return;
			let n = S.get(e);
			t ? S.set(e, t) : S.delete(e);
			let i = c.get(e);
			if (i && o) try {
				if (n?.instrumentId !== t?.instrumentId || n?.knobs !== t?.knobs) {
					let e = L(i);
					Pe(i), e && !L(i) && ne(i, r.immediate());
				}
				Re(i.track) !== i.patternSwap && ({table: i.table, swap: i.patternSwap} = Be(i.track), qe(i), je()), (n?.pan !== t?.pan || n?.sends !== t?.sends || n?.volumeDb !== t?.volumeDb) && (W(o), Ge(i, Fe(i.track)));
				let a = Le(o.tracks).get(e) ?? 0;
				if (a !== i.gainTarget) {
					let e = (n?.gainScale ?? 1) !== (t?.gainScale ?? 1), r = t?.gainSeconds ?? n?.gainSeconds ?? 0;
					j(i, a, e ? Number.isFinite(r) ? r : 0 : null);
				}
			} catch (e) {
				A(e);
			}
		},
		setTranspose(e) {
			Number.isFinite(e) && (C = Math.max(-48, Math.min(48, Math.round(e))));
		},
		atBoundary(e, t, n = {}) {
			let i = {
				tick: null,
				cancel: () => {}
			};
			if (y) return i;
			if (m !== "playing" || e === "now" || !o) return t(m === "playing" ? r.now() : r.immediate()), i;
			let a = as(o), s = e === "beat" ? a.beatLineAtOrAfter : a.barLineAtOrAfter, c = s(Math.floor(Math.max(0, Se())) + 1), l = ll(o.loop);
			if (_ && l && c >= l.end) {
				let e = s(l.start);
				c = e < l.end ? e : l.start;
			}
			let u = {
				action: t,
				drop: n.drop === !0,
				onDrop: n.onDrop
			};
			return w.set(c, [...w.get(c) ?? [], u]), je(), {
				tick: c,
				cancel: () => {
					u.canceled = !0;
					let e = w.get(c);
					if (!e?.includes(u)) return;
					let t = e.filter((e) => e !== u);
					t.length > 0 ? w.set(c, t) : w.delete(c);
				}
			};
		},
		jumpAt(e, t) {
			if (y) return;
			let n = dl(e);
			if (m !== "playing" || !o) {
				h = n, g = n;
				return;
			}
			let i = ll(o.loop);
			if ((!i || n >= i.end) && n >= p) {
				Oe(t);
				return;
			}
			T++;
			let a = ++b;
			for (let e of [...c.values()]) if (!F(e, t, a)) return;
			V(n), ie(n, t), N.relocate(n, t);
			let s = _ && i ? i.end : Infinity, l = T, u = U;
			U = n;
			try {
				De(t, (e) => e <= n || e >= s);
			} finally {
				U = u;
			}
			if (l !== T || m !== "playing") return;
			let d = b;
			Te(n, t), b === d && (r.relocate(t, n), pe = t, me(t));
		},
		stopAt(e) {
			!y && m === "playing" && Oe(e);
		},
		bendPitch(e, t, n, r = "game", i) {
			if (!y) {
				if (r !== "game") B(r, e, t, n, i);
				else for (let a of c.values()) z(a, e, t, n, r, i);
			}
		},
		meterPeaks() {
			let e = {
				tracks: {},
				buses: {}
			};
			for (let [t, n] of c) {
				let r = n.channel.readPeak();
				r !== null && (e.tracks[t] = r);
			}
			for (let [t, n] of l) {
				let r = n.channel.readPeak();
				r !== null && (e.buses[t] = r);
			}
			return e;
		},
		subscribe(e) {
			return x.add(e), () => void x.delete(e);
		},
		dispose() {
			y || (m !== "stopped" && Ke(), y = !0, We(), ke(), r.clearInterval(xe), r.setLoop(null), n && r.dispose(), x.clear(), o = null, s = null);
		}
	};
}
var pl = -60, ml = 1 / 30, hl = Li.frequency.max, gl = Li.Q.default, _l = .1, vl = .05, K = .005, yl = .02, bl = .7, xl = 1e-4, Sl = "A game rule could not be applied.";
function Cl(e, t) {
	let n = ta(e), r = (e) => {
		let n = t.find((t) => t.id === e);
		return n ? ra(n, n.defaultValue) : null;
	}, i = (e) => {
		let t = e ? r(e.dialId) : null;
		return e && t !== null ? ia(e.points, t) : null;
	}, a = i(n.tempo), o = i(n.transpose);
	return {
		bpm: a === null ? null : Math.min(400, Math.max(20, a)),
		transpose: o === null ? 0 : Math.max(-24, Math.min(24, Math.round(o)))
	};
}
function wl() {
	let e = globalThis.document;
	return e && typeof e.addEventListener == "function" && typeof e.removeEventListener == "function" ? e : null;
}
function Tl(e, t) {
	return e === void 0 || t === void 0 ? e === t : Math.abs(e - t) <= xl * Math.max(1, Math.abs(e), Math.abs(t));
}
function El(e, t) {
	if (!e || !t) return e === t;
	let n = Object.keys(e);
	return n.length === Object.keys(t).length && n.every((n) => Object.hasOwn(t, n) && Tl(e[n], t[n]));
}
function Dl(e, t) {
	return !e || !t ? e === t : Tl(e.gainScale, t.gainScale) && Tl(e.volumeDb, t.volumeDb) && Tl(e.pan, t.pan) && El(e.sends, t.sends) && El(e.knobs, t.knobs) && e.instrumentId === t.instrumentId && e.patternId === t.patternId;
}
function Ol(e, t, n, r) {
	let i = Math.min(1, Math.max(0, t));
	if (e === "track:volume") return pl + i * 72;
	if (e === "track:pan") return La(i * 2 - 1);
	if (e.startsWith("track:send:")) return r.has(e.slice(11)) ? Ra(i) : null;
	let a = n ? hn(n, e) : null;
	return a && !a.rebuild ? Me(a, i) : null;
}
function kl() {
	return Array.from({ length: 12 }, (e, t) => 1200 * Math.log2(1 - .98 * ((t + 1) / 12)));
}
function Al(e, t = {}) {
	let n = t.transport === void 0, r = t.transport ?? e.createTransport(), i = (e, n) => {
		try {
			t.onError ? t.onError(e, n) : console.error(e, n);
		} catch {}
	}, a = e.createMusicChain(t.destination ?? e.destination, i), { cue: o, pause: s, hidden: c } = a, l = t.deck?.(a.input) ?? null, u = l ? Uo(r, l) : null, d = u?.transport ?? r, f = !1, p = (e) => {
		f || (f = !0, i(Sl, e));
	}, m = fl(e, {
		onError: (e, t) => e === Sl ? p(t) : i(e, t),
		destination: a.input,
		transport: d
	}), h = null, g = [], _ = ta({}), v = /* @__PURE__ */ new Map(), y = /* @__PURE__ */ new Map(), b = /* @__PURE__ */ new Map(), x = !1, S = null, C = 0, w = null, T = 0, E = null, D = /* @__PURE__ */ new Map(), O = /* @__PURE__ */ new Map(), k = /* @__PURE__ */ new Map(), A = /* @__PURE__ */ new Map(), j = /* @__PURE__ */ new Map(), M = null, N = !1, P = 0, F = null, I = null, L = null, R = !1, z = (e) => y.get(e) ?? v.get(e), ee = (e) => e.tick === null ? null : e, B = () => d.immediate(), te = (e, t, n, r = B()) => {
		e.rampTo(t, Math.max(K, n), r);
	}, ne = (e) => {
		e !== null && d.clearTimeout(e);
	}, re = () => m.getState() === "playing", ie = (e) => v.get(e)?.value ?? null, ae = () => {
		let e = _.tempo, t = e ? ie(e.dialId) : null, n = e && t !== null ? ia(e.points, t) : null;
		if (!e || n === null) {
			w?.cancel(), w = null, S !== null && h && Number.isFinite(h.bpm) && m.setTempoRule(null), S = null;
			return;
		}
		let r = Math.min(400, Math.max(20, n));
		if (C = r, S === null || !Tl(S, r) || w) {
			if (e.landing === "now" || !re()) {
				w?.cancel(), w = null, S = r, m.setTempoRule(r);
				return;
			}
			w || S !== null && Tl(S, r) || (S = r, w = ee(m.atBoundary("bar", (e) => {
				w = null;
				let t = C;
				S = t;
				let n = _.tempo ? _.tempo.glideBeats * 60 / Math.max(20, d.tempo()) : 0;
				m.setTempoRule(t, {
					time: e,
					glideSeconds: Math.max(K, n)
				});
			})));
		}
	}, oe = () => {
		let e = _.transpose, t = e ? ie(e.dialId) : null, n = e && t !== null ? ia(e.points, t) : null, r = n === null ? 0 : Math.max(-24, Math.min(24, Math.round(n)));
		r !== T && (T = r, E?.cancel(), E = ee(m.atBoundary("bar", () => {
			E = null, m.setTranspose(T);
		})));
	}, se = (e) => e ? g.find((t) => t.id === e) ?? null : null, ce = (e) => {
		let t = {};
		for (let n of _.swaps) n.trackId === e && O.get(n.id) === !0 && (n.kind === "instrument" ? t.instrumentId = n.to : t.patternId = n.to);
		return t;
	}, le = () => {
		if (h) {
			for (let e of _.swaps) {
				let t = v.get(e.dialId);
				t && O.set(e.id, aa(t.value, e.threshold, t.dial.cushion, O.get(e.id) ?? null));
			}
			for (let e of h.tracks) {
				let t = ce(e.id), n = k.get(e.id) ?? {};
				if (t.instrumentId === n.instrumentId && t.patternId === n.patternId) {
					A.get(e.id)?.cancel(), A.delete(e.id);
					continue;
				}
				if (A.has(e.id)) continue;
				let r = e.id, i = ee(m.atBoundary("bar", () => {
					A.delete(r), k.set(r, ce(r)), ue();
				}));
				i && A.set(r, i);
			}
		}
	}, ue = (e) => {
		if (!h) return;
		let t = new Set(fa(h).map((e) => e.id)), n = /* @__PURE__ */ new Map(), r = (e) => {
			let t = n.get(e.id);
			return t || n.set(e.id, t = {}), t;
		}, i = new Map(h.tracks.map((e) => [e.id, e]));
		for (let [e, t] of k) {
			let n = i.get(e);
			n && (t.instrumentId !== void 0 && (r(n).instrumentId = t.instrumentId), t.patternId !== void 0 && (r(n).patternId = t.patternId));
		}
		let o = m.getState() === "stopped" ? 0 : e;
		for (let e of _.layers) {
			let t = i.get(e.trackId), n = v.get(e.dialId);
			if (!t || !n) continue;
			let a = D.get(e.id) ?? null, s = aa(n.value, e.threshold, n.dial.cushion, a);
			D.set(e.id, s);
			let c = r(t);
			c.gainScale = (c.gainScale ?? 1) * +!!s, c.gainSeconds = Math.max(c.gainSeconds ?? 0, o ?? e.fadeSeconds);
		}
		let s = { ...Bi(h) };
		for (let e of _.links) {
			let n = ie(e.dialId), a = n === null ? null : ia(e.points, n);
			if (a === null) continue;
			if (Ii(e.target)) {
				let t = e.target === "master:filter.Q" ? "Q" : "frequency";
				s[t] = Me(Li[t], a);
				continue;
			}
			let o = e.trackId === void 0 ? void 0 : i.get(e.trackId);
			if (!o) continue;
			let c = se(k.get(o.id)?.instrumentId ?? o.instrumentId), l = Ol(e.target, a, c, t);
			if (l === null) continue;
			let u = r(o);
			e.target === "track:volume" ? u.volumeDb = l : e.target === "track:pan" ? u.pan = l : e.target.startsWith("track:send:") ? u.sends = {
				...u.sends,
				[e.target.slice(11)]: l
			} : u.knobs = {
				...u.knobs,
				[e.target]: l
			};
		}
		for (let [e, t] of n) Dl(j.get(e), t) || (j.set(e, t), m.setTrackControl(e, t));
		for (let e of [...j.keys()]) n.has(e) || (j.delete(e), m.setTrackControl(e, null));
		x || (!M || !Tl(M.frequency, s.frequency) || !Tl(M.Q, s.Q)) && (M = s, a.setLowpass("master", s.frequency, s.Q, e === 0 ? K : _l));
	}, de = (e) => {
		if (h) try {
			ae(), oe(), le(), ue(e);
		} catch (e) {
			p(e);
		}
	}, fe = () => {
		if (x) return;
		let e = B();
		for (let t of v.values()) t.value = oa(t.dial, t.from, t.target, e - t.since);
		de();
	}, pe = d.setInterval(fe, ml), me = () => {
		w?.cancel(), w = null, S = null, E?.cancel(), E = null;
		for (let e of A.values()) e.cancel();
		A.clear(), D.clear(), O.clear();
	}, V = () => {
		I?.cancel(), I = null, L = null, ge();
	}, he = () => {
		let e = B();
		o.holdAt(e), te(o, 1, K, e);
	}, ge = () => {
		R && (R = !1, he());
	}, _e = () => F !== null || L !== null && L.action !== "jump", ve = () => {
		V(), ne(F), F = null, h && Number.isFinite(h.bpm) && m.releaseTempo(), S = null;
	}, ye = () => {
		te(o, 1, K), m.bendPitch([0], 0, B());
	}, H = (e) => {
		N = !1, a.setLowpass("muffle", hl, gl, e), te(s, 1, e), P > B() && (P = B() + Math.max(K, e));
	}, be = (e) => {
		if (!h) return 0;
		let t = m.getPositionTicks(), { loop: n } = h, r = e < t && n.enabled;
		if (!h.tempoChanges?.length) {
			let i = e - t + (r ? n.endTick - n.startTick : 0);
			return Math.max(0, i) * (60 / (Math.max(20, d.tempo()) * 960));
		}
		let i = Bo(h), a = r ? i.secondsBetween(t, n.endTick) + i.secondsBetween(n.startTick, e) : i.secondsBetween(t, e);
		return Math.max(0, a) / m.tempoRate();
	}, xe = (e) => {
		ne(F), F = d.setTimeout(() => {
			F = null;
			try {
				N && H(K), m.stop(), m.seek(0), ve(), de();
			} catch (e) {
				i("A cue could not finish.", e);
			}
		}, Math.max(0, e));
	}, Se = (e, t) => {
		let n = e.seconds;
		if (e.action === "jump") {
			let r = na(h ?? {}).find((t) => t.id === e.sectionId);
			if (!r) return;
			m.jumpAt(r.startTick, t), n > 0 && (o.cancelFrom(t), o.setAt(0, t), o.linearTo(1, t + n / 2));
			return;
		}
		if (e.action === "stop") {
			m.stopAt(t), m.seek(0), N && xe(t - B());
			return;
		}
		if (e.action === "fadeOut") {
			let e = Math.max(K, n);
			o.cancelFrom(t), o.setAt(1, t), o.linearTo(0, t + e), xe(t + e - B());
			return;
		}
		let r = n > 0 ? n : Ji, i = Math.max(20, d.tempo());
		m.slumpTempo(Math.max(1, i * yl), r, t), m.bendPitch(kl(), r, t), o.cancelFrom(t), o.setAt(1, t + r * bl), o.linearTo(0, t + r), xe(t + r - B());
	}, U = t.visibility === void 0 ? wl() : t.visibility, Ce = () => {
		!x && U && te(c, +!U.hidden, vl);
	};
	return U?.addEventListener("visibilitychange", Ce), U?.hidden && c.setAt(0, B()), {
		player: m,
		setGame(e, t, n) {
			if (x) return;
			let r = e?.id !== h?.id, i = e?.bpm !== h?.bpm || e?.tempoChanges !== h?.tempoChanges;
			if (r) {
				for (let e of j.keys()) m.setTrackControl(e, null);
				j.clear(), N && H(K), ve();
			}
			m.setSong(e, t), h = e, g = t, _ = ta(e ?? {}), (r || i) && (S = null), r && (f = !1, me(), k.clear(), m.setTranspose(0), T = 0);
			let a = /* @__PURE__ */ new Set();
			y.clear();
			for (let e of n) {
				if (a.has(e.id) || y.has(e.name)) continue;
				a.add(e.id);
				let t = v.get(e.id), n = ra(e, b.get(e.name) ?? b.get(e.id) ?? t?.target ?? e.defaultValue), r;
				if (!t) r = {
					dial: e,
					target: n,
					value: n,
					from: n,
					since: B()
				};
				else {
					let i = ra({
						...e,
						step: "continuous"
					}, t.value);
					r = n !== t.target || i !== t.value ? {
						dial: e,
						target: n,
						value: i,
						from: i,
						since: B()
					} : {
						...t,
						dial: e
					};
				}
				v.set(e.id, r), y.set(e.name, r);
			}
			for (let e of [...v.keys()]) a.has(e) || v.delete(e);
			de();
		},
		clearDial(e) {
			if (x) return;
			b.delete(e);
			let t = z(e);
			t && (b.delete(t.dial.id), b.delete(t.dial.name), t.value = t.from = t.target = ra(t.dial, t.dial.defaultValue), fe());
		},
		setDial(e, t, n = {}) {
			if (x || typeof e != "string" || !Number.isFinite(t)) return;
			b.set(e, t);
			let r = z(e);
			if (!r) return;
			let i = ra(r.dial, t);
			i !== r.target && (r.from = r.value, r.since = B(), r.target = i), n.jump && (r.value = r.from = r.target), fe();
		},
		dialValue: (e) => z(e)?.value ?? null,
		cue(e) {
			if (x || !h) return !1;
			let t = $i(h), n = t.find((t) => t.name === e) ?? t.find((t) => t.id === e);
			if (!n) return !1;
			let r = n.action === "jump" ? na(h).find((e) => e.id === n.sectionId) : void 0;
			if (n.action === "jump" && !r) return !1;
			if (!re()) return r ? m.seek(r.startTick) : (N && H(K), m.stop(), m.seek(0)), !0;
			if (F !== null && (ve(), ye()), V(), I = ee(m.atBoundary(n.landing, (e) => {
				I = null, L = null, R = !1;
				try {
					Se(n, e);
				} catch (e) {
					he(), i("A cue could not be played.", e);
				}
			}, {
				drop: !0,
				onDrop: V
			})), I && (L = n), n.action === "jump" && n.seconds > 0 && I && I.tick !== null) {
				let e = B() + be(I.tick), t = Math.max(B(), e - n.seconds / 2);
				o.cancelFrom(t), o.setAt(1, t), o.linearTo(0, Math.max(t + K, e)), R = !0;
			}
			return !0;
		},
		play() {
			x || (N && H(ea(h ?? {}).fadeSeconds), re() && _e() && (ve(), m.stop(), m.seek(0)), !re() && (ve(), ye(), de(), m.play()));
		},
		pause() {
			if (x || N || !re()) return;
			let e = ea(h ?? {});
			if (N = !0, V(), e.mode === "stop") {
				m.stop(), m.seek(0);
				return;
			}
			a.setLowpass("muffle", e.muffleHz, gl, e.fadeSeconds), e.mode === "freeze" && m.pause();
			let t = e.mode === "muffled" ? ya(e.levelDb) : e.fadeSeconds > 0 ? 0 : 1;
			t < 1 ? (te(s, t, e.fadeSeconds), P = Infinity) : P > B() && (te(s, t, e.fadeSeconds), P = B() + Math.max(K, e.fadeSeconds));
		},
		stop() {
			x || (N && H(K), m.stop(), ve(), de());
		},
		isPaused: () => N,
		settle: () => {
			for (let e of v.values()) e.value = e.from = e.target;
			D.clear(), O.clear(), de(0);
		},
		setMuffle(e, t) {
			if (x || !Number.isFinite(e)) return;
			let n = Math.min(hl, Math.max(Li.frequency.min, e));
			a.setLowpass("host", n, gl, Math.max(K, Number.isFinite(t) ? t : 0));
		},
		decodeAudio: (e) => l && !x ? l.decode(e) : Promise.reject(/* @__PURE__ */ Error("This player has no way to play audio.")),
		setAudio(e) {
			x || u?.setSong(e);
		},
		dispose() {
			x || (x = !0, d.clearInterval(pe), ne(F), U?.removeEventListener("visibilitychange", Ce), m.dispose(), u?.dispose(), n && d.dispose(), a.dispose(), v.clear(), y.clear(), b.clear());
		}
	};
}
//#endregion
//#region src/engine/patch-io.ts
var jl = {
	id: 256,
	name: 256,
	category: 1024,
	description: 8192
}, Ml = /[\u0000-\u001f\u007f]/, Nl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/, Pl = 4;
function Fl(e, t) {
	return typeof e == "string" ? e : t;
}
function Il(e, t) {
	return Array.isArray(e) ? e.map((e) => {
		if (typeof e != "object" || !e || !Array.isArray(e.connections)) return e;
		let n = e.connections.flatMap((e) => {
			let n = typeof e == "object" && e ? mn(e.target) : null;
			if (n?.kind !== "layer") return [e];
			let r = t.get(n.layer);
			return r === void 0 ? [] : [{
				...e,
				target: fn(r, n.path)
			}];
		});
		return {
			...e,
			connections: n
		};
	}) : e;
}
function Ll(e) {
	let t = e;
	if (typeof e == "string") try {
		t = JSON.parse(e);
	} catch {
		return {
			ok: !1,
			error: "This file is not valid JSON, so it can't be an instrument patch."
		};
	}
	if (typeof t != "object" || !t || Array.isArray(t)) return {
		ok: !1,
		error: "An instrument patch must be a JSON object."
	};
	let n = t, r = n.id;
	if (typeof r != "string" || r.trim() === "") return {
		ok: !1,
		error: "The patch has no id."
	};
	if (Object.hasOwn(Object.prototype, r) || r === "prototype") return {
		ok: !1,
		error: "The patch id is a reserved object key."
	};
	for (let [e, t] of Object.entries(jl)) {
		let r = n[e];
		if (typeof r != "string") continue;
		let i = e === "description" ? Nl : Ml;
		if (r.length > t || i.test(r)) return {
			ok: !1,
			error: `The patch ${e} is too long or contains control characters.`
		};
	}
	if (typeof n.category == "string" && n.category.split("/").filter((e) => e.trim()).length > Pl) return {
		ok: !1,
		error: "The patch category has too many folder levels."
	};
	if (!Array.isArray(n.layers) || n.layers.length === 0) return {
		ok: !1,
		error: "The patch has no layers, so there is nothing to play."
	};
	let i = n.kit !== null && typeof n.kit == "object" && !Array.isArray(n.kit) ? n.kit : null, a = i && Object.hasOwn(i, "pads") ? i.pads : void 0, o = Array.isArray(a) ? 96 : 3, s = [];
	for (let [e, t] of n.layers.slice(0, o).entries()) {
		if (typeof t != "object" || !t) return {
			ok: !1,
			error: `Layer ${e + 1} is not an object.`
		};
		let n = t;
		if (!_(n.voiceType)) return {
			ok: !1,
			error: `Layer ${e + 1} uses an unknown voice type: ${JSON.stringify(n.voiceType)}.`
		};
		s.push({
			voiceType: n.voiceType,
			polyphony: $r(n.polyphony),
			volume: ei(n.volume),
			params: Ie(n.voiceType, n.params)
		});
	}
	let c, l = n.lfos;
	if (Array.isArray(a)) {
		let e = pr(a, s, Object.hasOwn(i, "home") ? i.home : void 0);
		if (!e) return {
			ok: !1,
			error: "The drum kit has no pads, so there is nothing to play."
		};
		c = e.kit, s = e.layers, l = Il(l, e.moved);
	}
	let u = {
		id: r,
		name: Fl(n.name, "Untitled"),
		category: Fl(n.category, "Uncategorized"),
		description: Fl(n.description, ""),
		layers: s
	};
	c && (u.kit = c);
	let d = wn(n.effects);
	d.length > 0 && (u.effects = d);
	let f = Tn(l, u);
	f.length > 0 && (u.lfos = f);
	let p = un(n.repeat);
	return p && (u.repeat = p), {
		ok: !0,
		patch: u
	};
}
//#endregion
//#region src/song/destination.ts
var Rl = { cuckblox: {
	name: "CUCKBLOX",
	targetLufs: -18
} };
Object.keys(Rl);
function zl(e) {
	return typeof e == "string" && Object.hasOwn(Rl, e);
}
//#endregion
//#region src/state/immutable.ts
var Bl = /* @__PURE__ */ new Set([
	"__proto__",
	"prototype",
	"constructor"
]);
function Vl(e) {
	return Bl.has(e);
}
function Hl(e) {
	let t = 0;
	for (let n of Bl) Object.hasOwn(e, n) && t++;
	return t;
}
//#endregion
//#region src/state/mix-normalize.ts
var Ul = 40, Wl = 16, Gl = Wl * 4, Kl = 16, ql = (e, t) => Object.hasOwn(e, t) ? e[t] : void 0;
function Jl(e) {
	if (typeof e != "string") return null;
	let t = e.trim();
	return t.length > 0 && t.length <= 64 && !Vl(t) ? t : null;
}
function Yl(e) {
	return typeof e == "number" && Number.isFinite(e) ? Math.min(16, Math.max(1, Math.round(e))) : null;
}
function Xl(e) {
	return typeof e == "number" && Number.isFinite(e) ? Math.min(6, Math.max(-60, e)) : null;
}
function Zl(e, t) {
	return typeof e == "string" && e.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, Ul).trim() || t;
}
function Ql(e) {
	if (typeof e != "object" || !e || Array.isArray(e)) return null;
	let t = {}, n = 0, r = 0;
	for (let i in e) {
		if (n >= Wl || r++ >= Gl) break;
		if (!Object.hasOwn(e, i)) continue;
		let a = Jl(i), o = Ra(ql(e, i));
		a === null || a !== i || o <= 0 || (t[a] = o, n++);
	}
	return n > 0 ? t : null;
}
function $l(e, t) {
	let n = La(ql(t, "pan"));
	n !== 0 && (e.pan = n);
	let r = Ql(ql(t, "sends"));
	r && (e.sends = r);
	let i = Yl(ql(t, "voiceLimit"));
	i !== null && (e.voiceLimit = i);
}
function eu(e) {
	if (typeof e != "object" || !e || Array.isArray(e)) return null;
	let t = e, n = Jl(ql(t, "id")), r = ql(t, "type");
	return n === null || !Xt(r) ? null : {
		id: n,
		name: Zl(ql(t, "name"), Yt[r]),
		type: r,
		params: nn(r, ql(t, "params")),
		returnDb: Xl(ql(t, "returnDb")) ?? 0,
		mute: ql(t, "mute") === !0
	};
}
function tu(e, t, n) {
	if (e === void 0) return null;
	if (!Array.isArray(e)) return t(`${n} had an unreadable list of send buses, so it got the default Reverb and Delay.`), null;
	let r = [], i = Math.max(0, e.length - Kl);
	for (let t of e.slice(0, Kl)) {
		let e = eu(t);
		!e || r.length >= 4 || r.some((t) => t.id === e.id) ? i++ : r.push(e);
	}
	return i > 0 && t(`${n}: dropped ${i === 1 ? "a send bus" : `${i} send buses`} that couldn't be read or didn't fit.`), r;
}
function nu(e, t) {
	if (!e.sends) return e;
	let n = Object.entries(e.sends).filter(([e]) => t.has(e));
	if (n.length === Object.keys(e.sends).length) return e;
	let r = { ...e };
	return n.length > 0 ? r.sends = Object.fromEntries(n) : delete r.sends, r;
}
//#endregion
//#region src/song/pattern-rows.ts
var ru = {
	holds: 0,
	ratchets: 1,
	nudges: 0,
	flams: 0,
	conditions: ""
}, iu = Object.keys(ru);
function au(e, t) {
	let n = e.stepSize === void 0 ? null : Js(e.stepSize), r = n !== null && !(t.stepSize !== void 0 && Ks(n, t.stepSize)) ? n : void 0, i = Math.round(ac(e.length, 1, 64, NaN)), a = Number.isNaN(i) || i === t.length && r === void 0 ? void 0 : i, o = a ?? t.length, s = Array.from({ length: o }, (t, n) => ac(e.steps[n], 0, 1, 0)), c = {
		note: e.note,
		steps: s
	};
	a !== void 0 && (c.length = a), r !== void 0 && (c.stepSize = r), e.muted === !0 && (c.muted = !0);
	let l = (e) => s[e] > 0, u = Array(o).fill(ru.holds), d = e.steps.length !== o;
	for (let t = 0; t < o; t++) {
		let n = Math.floor(ac(e.holds?.[t], 0, 64, 0)), r = d || n > o ? Math.min(n, o - t) : n;
		if (!(!l(t) || r < 2)) {
			for (let e = t + 1; e < t + r; e++) if (l(e % o)) {
				r = e - t;
				break;
			}
			r >= 2 && (u[t] = r);
		}
	}
	let f = (e, t) => s.map((n, r) => l(r) ? t(r) : ru[e]), p = {
		holds: u,
		ratchets: f("ratchets", (t) => Math.round(ac(e.ratchets?.[t], 1, 8, 1))),
		nudges: f("nudges", (t) => ac(e.nudges?.[t], -.5, .5, 0) || 0),
		flams: f("flams", (t) => ac(e.flams?.[t], 0, 1, 0)),
		conditions: f("conditions", (t) => rc(nc(e.conditions?.[t])))
	};
	for (let e of iu) p[e].some((t) => t !== ru[e]) && (c[e] = p[e]);
	let m = ac(e.ratchetFade, -1, 1, 0);
	m !== 0 && (c.ratchetFade = m);
	let h = Math.round(ac(e.flamGap, 1, 240, 60));
	return h !== 60 && (c.flamGap = h), c;
}
//#endregion
//#region src/state/pattern-normalize.ts
var ou = 128, su = 40, q = (e, t) => Object.hasOwn(e, t) ? e[t] : void 0;
function cu(e) {
	return typeof e == "object" && e && !Array.isArray(e) ? e : null;
}
function lu(e) {
	if (typeof e != "string") return null;
	let t = e.trim();
	return t.length > 0 && t.length <= ou ? t : null;
}
function uu(e, t) {
	if (typeof e != "string") return t;
	let n = e.slice(0, 160).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
	return Array.from(n).slice(0, su).join("").trim() || t;
}
function du(e) {
	return typeof e == "number" && Number.isFinite(e) ? Math.min(64, Math.max(1, Math.round(e))) : null;
}
function fu(e) {
	return typeof e == "number" && Number.isFinite(e) ? Math.min(1, Math.max(0, e)) : null;
}
function pu(e) {
	return typeof e == "number" && Number.isInteger(e) && e >= 1 && e <= 16 ? e : null;
}
function mu(e) {
	return typeof e == "number" && Number.isFinite(e) ? Math.min(1, Math.max(0, e)) : 0;
}
function hu(e) {
	if (typeof e == "string") return Vs(e) ? e : null;
	let t = cu(e);
	if (!t) return null;
	let n = q(t, "n"), r = q(t, "m"), i = q(t, "of");
	return typeof n != "number" || typeof r != "number" || !Hs(i) ? null : Js({
		n,
		m: r,
		of: i
	});
}
var gu = 64;
function _u(e, t) {
	let n = cu(e);
	if (!n) return null;
	let r = q(n, "note"), i = q(n, "steps");
	if (typeof r != "number" || !Number.isFinite(r) || !Array.isArray(i)) return null;
	let a = Math.round(r);
	if (a < 0 || a > 127) return null;
	let o = {
		note: a,
		steps: i.slice(0, 64).map(mu)
	}, s = du(q(n, "length"));
	s !== null && (o.length = s);
	let c = hu(q(n, "stepSize"));
	c !== null && (o.stepSize = c), q(n, "muted") === !0 && (o.muted = !0);
	for (let e of iu) {
		let t = q(n, e);
		if (!Array.isArray(t)) continue;
		let r = ru[e];
		o[e] = t.slice(0, 64).map((e) => typeof e == typeof r ? typeof e == "string" ? e.slice(0, gu) : e : r);
	}
	let l = q(n, "ratchetFade");
	typeof l == "number" && (o.ratchetFade = l);
	let u = q(n, "flamGap");
	return typeof u == "number" && (o.flamGap = u), au(o, t);
}
function vu(e) {
	let t = cu(e);
	if (!t) return null;
	let n = lu(q(t, "id"));
	if (n === null) return null;
	let r = du(q(t, "length")) ?? 16, i = q(t, "stepSize"), a = Vs(i) ? i : "1/16", o = q(t, "rows"), s = [], c = /* @__PURE__ */ new Set();
	if (Array.isArray(o)) for (let e of o.slice(0, 64)) {
		let t = _u(e, {
			length: r,
			stepSize: a
		});
		if (t && !c.has(t.note) && (c.add(t.note), s.push(t), s.length >= 16)) break;
	}
	let l = {
		id: n,
		name: uu(q(t, "name"), "Pattern"),
		length: r,
		stepSize: a,
		swing: fu(q(t, "swing")) ?? 0,
		rows: s
	}, u = pu(q(t, "realign"));
	return u !== null && (l.realign = u), l;
}
function yu(e, t, n) {
	if (e === void 0) return null;
	if (!Array.isArray(e)) return t(`${n} had an unreadable pattern list, so its pattern clips are now empty.`), null;
	let r = [], i = /* @__PURE__ */ new Set(), a = 0;
	for (let t of e.slice(0, 128)) {
		let e = vu(t);
		if (!e || i.has(e.id)) {
			a++;
			continue;
		}
		i.add(e.id), r.push(e);
	}
	return a += Math.max(0, e.length - 128), a > 0 && t(`${n}: dropped ${a} unreadable or repeated ${a === 1 ? "pattern" : "patterns"}.`), r.length > 0 ? r : null;
}
function bu(e, t, n, r) {
	let i = 0, a = e.clips.map((e) => {
		if (e.patternId === void 0 || t.has(e.patternId)) return e;
		i++;
		let { patternId: n, patternOffset: r, ...a } = e;
		return a;
	});
	return i === 0 ? e : (n(`${r}: ${i} pattern ${i === 1 ? "clip lost its pattern" : "clips lost their patterns"}, so ${i === 1 ? "it is" : "they are"} now empty.`), {
		...e,
		clips: a
	});
}
//#endregion
//#region src/song/arrange.ts
var xu = [...la, "none"];
function Su(e) {
	return e === "none" || ua(e);
}
function Cu(e) {
	return e.role ?? "none";
}
function wu(e) {
	return xu.indexOf(e);
}
function Tu(e) {
	let t = !0;
	for (let n = 1; n < e.length && t; n++) wu(Cu(e[n - 1])) > wu(Cu(e[n])) && (t = !1);
	return t ? e : e.map((e, t) => ({
		track: e,
		i: t,
		g: wu(Cu(e))
	})).sort((e, t) => e.g - t.g || e.i - t.i).map((e) => e.track);
}
function Eu(e) {
	if (!Array.isArray(e)) return [];
	let t = new Set(e.filter(Su));
	return xu.filter((e) => t.has(e));
}
function Du(e) {
	return Number.isFinite(e) ? Math.min(40, Math.max(3, Math.round(e * 16) / 16)) : 6;
}
function Ou(e) {
	return typeof e == "number" && Number.isFinite(e) ? Du(e) : null;
}
//#endregion
//#region src/song/track-colors.ts
var ku = /^#[0-9a-f]{6}$/;
function Au(e) {
	if (typeof e != "string") return null;
	let t = e.trim().toLowerCase();
	return ku.test(t) ? t : null;
}
//#endregion
//#region src/state/document.ts
function ju(e, t) {
	let n = Au(J(t, "color"));
	n && (e.color = n, J(t, "colorPicked") === !0 && (e.colorPicked = !0));
	let r = Ou(J(t, "height"));
	r !== null && (e.height = r);
}
var Mu = "Untitled Song", Nu = "Track", Pu = 120, Fu = -60, Iu = 12, Lu = [
	2,
	4,
	8,
	16
], Ru = 32767, zu = 384e5, Bu = 128, Vu = {
	rack: 1024,
	songs: 64,
	tracksPerSong: 128,
	clipsPerTrack: 512,
	notesPerClip: 2e4,
	totalNotes: 1e5
}, Hu = 1024, Uu = 50, Wu = (e, t, n) => Math.min(n, Math.max(t, e));
function Gu(e) {
	return typeof e == "number" && Number.isFinite(e);
}
function J(e, t) {
	return Object.hasOwn(e, t) ? e[t] : void 0;
}
function Y(e, t, n = `${t}s`) {
	return `${e.toLocaleString("en-US")} ${e === 1 ? t : n}`;
}
function Ku(e) {
	return Gu(e) ? Wu(e, 20, 400) : null;
}
function qu(e) {
	return Gu(e) ? Wu(e, Fu, Iu) : null;
}
function Ju(e) {
	return Gu(e) ? Wu(Math.round(e), 0, zu) : null;
}
function Yu(e) {
	return Gu(e) ? Wu(Math.round(e), 1, zu) : null;
}
function Xu(e) {
	if (typeof e != "object" || !e) return null;
	let t = J(e, "beats"), n = J(e, "unit");
	return typeof t != "number" || !Number.isInteger(t) || t < 1 || t > 32 || typeof n != "number" || !Lu.includes(n) ? null : {
		beats: t,
		unit: n
	};
}
function Zu(e) {
	if (typeof e != "object" || !e) return null;
	let t = Ju(J(e, "startTick")), n = Ju(J(e, "endTick"));
	return t === null || n === null ? null : {
		enabled: J(e, "enabled") === !0,
		startTick: t,
		endTick: Math.max(t, n)
	};
}
var Qu = /[\u0000-\u001f\u007f]/g;
function $u(e, t) {
	if (typeof e != "string") return t;
	let n = e.slice(0, 400).replace(Qu, " ").trim();
	return n.length > 100 && (n = Array.from(n).slice(0, 100).join("").trim()), n || t;
}
function ed(e) {
	if (typeof e != "string") return null;
	let t = e.trim();
	return t.length > 0 && t.length <= Bu ? t : null;
}
function td() {
	return {
		beats: 4,
		unit: 4
	};
}
function nd() {
	return {
		enabled: !1,
		startTick: 0,
		endTick: 0
	};
}
function rd(e, t = Vu.totalNotes, n = {}) {
	let r = [], i = 0, a = 0, o = 0;
	return {
		rackIds: new Set(e),
		notesLeft: Math.max(0, t),
		...n.clipReader ? { clipReader: n.clipReader } : {},
		warn(e) {
			r.length < Uu ? r.push(e) : i++;
		},
		overBudget(e) {
			o += e;
		},
		record(e) {
			return typeof e != "object" || !e || Array.isArray(e) ? null : (a += Hl(e), e);
		},
		warnings() {
			let e = [...r];
			return o > 0 && e.push(`The project held more notes than the ${Y(Vu.totalNotes, "note")} limit, so ${Y(o, "note")} were dropped.`), a > 0 && e.push(`Ignored ${Y(a, "unsafe key")} (such as "__proto__") in the file.`), i > 0 && e.push(`…and ${Y(i, "more problem")}.`), e;
		}
	};
}
function id(e, t) {
	let n = t.record(e);
	if (!n) return null;
	let r = Ju(J(n, "tick")), i = Yu(J(n, "durationTicks")), a = J(n, "midi"), o = J(n, "velocity");
	if (r === null || i === null || !Gu(a) || !Gu(o)) return null;
	let s = Math.round(a);
	return s < 0 || s > 127 ? null : {
		tick: r,
		durationTicks: i,
		midi: s,
		velocity: Wu(o, 0, 1)
	};
}
var ad = (e, t) => e.tick - t.tick || e.midi - t.midi;
function od(e, t, n) {
	return e ? `${t} "${e}"` : `${t} ${n}`;
}
function sd(e) {
	return typeof e == "object" && e && !Array.isArray(e) ? ed(J(e, "id")) : null;
}
function cd(e, t, n, r, i, a) {
	if (!Array.isArray(e)) return e !== void 0 && n.warn(`${r} had an unreadable ${i} list, so it is now empty.`), [];
	let o = Math.min(e.length, t);
	e.length > o && n.warn(`${r} held more than ${Y(o, i)}; the extra ${Y(e.length - o, i)} were dropped.`);
	let s = [], c = /* @__PURE__ */ new Set(), l = 0, u = 0;
	for (let t = 0; t < o; t++) {
		let n = sd(e[t]);
		if (n !== null && c.has(n)) {
			u++;
			continue;
		}
		let r = a(e[t]);
		r ? (c.add(r.id), s.push(r)) : l++;
	}
	return l > 0 && n.warn(`${r}: dropped ${Y(l, `unreadable ${i}`)}.`), u > 0 && n.warn(`${r}: dropped ${Y(u, i)} that repeated an earlier ${i}'s id.`), s;
}
function ld(e, t, n = "A track") {
	let r = t.record(e);
	if (!r) return null;
	let i = ed(J(r, "id")), a = Ju(J(r, "startTick")), o = Yu(J(r, "lengthTicks")), s = J(r, "notes");
	if (i === null || a === null || o === null || !Array.isArray(s)) return null;
	let c = $u(J(r, "name"), ""), l = `${n}, ${od(c, "clip", i)}`, u = lu(J(r, "patternId"));
	if (u !== null) {
		let e = Ju(J(r, "patternOffset")) ?? 0;
		return {
			id: i,
			name: c,
			startTick: a,
			lengthTicks: o,
			notes: [],
			patternId: u,
			...e > 0 && { patternOffset: e }
		};
	}
	let d = Math.min(s.length, Vu.notesPerClip);
	s.length > d && t.warn(`${l} held more than ${Y(d, "note")}; the extra ${Y(s.length - d, "note")} were dropped.`);
	let f = [], p = 0;
	for (let e = 0; e < d; e++) {
		let n = id(s[e], t);
		if (!n) {
			p++;
			continue;
		}
		if (t.notesLeft <= 0) {
			t.overBudget(d - e);
			break;
		}
		t.notesLeft--, f.push(n);
	}
	p > 0 && t.warn(`${l}: dropped ${Y(p, "invalid note")}.`), f.sort(ad);
	let m = {
		id: i,
		name: c,
		startTick: a,
		lengthTicks: o,
		notes: f
	}, h = ed(J(r, "poolId"));
	h !== null && (m.poolId = h);
	let g = Is(J(r, "swing"));
	return g && (m.swing = g), t.clipReader?.(r, m, t, l), m;
}
function ud(e, t, n = "A song") {
	let r = t.record(e);
	if (!r) return null;
	let i = ed(J(r, "id"));
	if (i === null) return null;
	let a = $u(J(r, "name"), Nu), o = `${n}, ${od(a, "track", i)}`, s = J(r, "instrumentId"), c = null;
	typeof s == "string" && t.rackIds.has(s) ? c = s : s != null && t.warn(`${o} used an instrument that isn't in the rack, so it is now silent.`);
	let l = J(r, "volume"), u = qu(l);
	u === null && (l !== void 0 && t.warn(`${o} had an unreadable volume, so it was reset to 0 dB.`), u = 0);
	let d = cd(J(r, "clips"), Vu.clipsPerTrack, t, o, "clip", (e) => ld(e, t, o)), f = {
		id: i,
		name: a,
		instrumentId: c,
		volume: u,
		mute: J(r, "mute") === !0,
		solo: J(r, "solo") === !0,
		clips: d
	}, p = J(r, "role");
	return ua(p) && (f.role = p), J(r, "ignoresGlide") === !0 && (f.ignoresGlide = !0), $l(f, r), ju(f, r), f;
}
function dd(e, t) {
	let n = t.record(e);
	if (!n) return null;
	let r = ed(J(n, "id"));
	if (r === null) return null;
	let i = $u(J(n, "name"), Mu), a = `Song "${i}"`, o = Ku(J(n, "bpm"));
	o === null && (t.warn(`${a} had an unreadable tempo, so it was set to ${Pu} BPM.`), o = Pu);
	let s = Xu(t.record(J(n, "timeSignature")));
	s ||= (t.warn(`${a} had an unreadable time signature, so it was set to 4/4.`), td());
	let c = gd(J(n, "tempoChanges"), o, t, a), l = _d(J(n, "meterChanges"), s, t, a);
	o = c.bpm, s = l.timeSignature;
	let u = Zu(t.record(J(n, "loop")));
	u ||= (J(n, "loop") !== void 0 && t.warn(`${a} had an unreadable loop region, so looping was turned off.`), nd());
	let d = J(n, "sourcePpq"), f = typeof d == "number" && Number.isInteger(d) && d >= 1 && d <= Ru ? d : null, p = tu(J(n, "buses"), t.warn, a), m = new Set(fa({ buses: p ?? void 0 }).map((e) => e.id)), h = yu(J(n, "patterns"), t.warn, a), g = new Set((h ?? []).map((e) => e.id)), _ = cd(J(n, "tracks"), Vu.tracksPerSong, t, a, "track", (e) => {
		let n = ud(e, t, a);
		return n && bu(nu(n, m), g, t.warn, a);
	}), v = {
		id: r,
		name: i,
		bpm: o,
		timeSignature: s,
		...c.changes.length ? { tempoChanges: c.changes } : {},
		...l.changes.length ? { meterChanges: l.changes } : {},
		loop: u,
		sourcePpq: f,
		tracks: Tu(_)
	};
	p && (v.buses = p), h && (v.patterns = h);
	let y = Eu(J(n, "folded"));
	y.length && (v.folded = y);
	let b = Ds(J(n, "overrides"), t.rackIds, t.warn, a);
	b && (v.overrides = b), Kd(v, n, {
		trackIds: new Set(_.map((e) => e.id)),
		busIds: m,
		patternIds: g,
		rackIds: t.rackIds
	}, (e) => t.warn(`${a}: ${e}`));
	let x = vd(J(n, "glides"), t, a);
	return x.length && (v.glides = x), v;
}
function fd(e) {
	if (!Gu(e)) return null;
	let t = Math.round(e);
	return t >= 0 && t <= zu ? t : null;
}
function pd(e, t, n, r, i, a) {
	if (e === void 0) return [];
	if (!Array.isArray(e)) return i(` had an unreadable ${a} list, so it is now empty.`), [];
	let o = Math.min(e.length, t * 4), s = [], c = 0;
	for (let t = 0; t < o; t++) {
		let i = r(e[t]), a = i && n(i);
		a ? s.push(a) : c++;
	}
	c > 0 && i(`: dropped ${Y(c, `unreadable ${a}`)}.`), s.sort((e, t) => e.tick - t.tick);
	let l = [];
	for (let e of s) l.length > 0 && l[l.length - 1].tick === e.tick ? l[l.length - 1] = e : l.push(e);
	return l;
}
function md(e, t, n, r, i) {
	if (e.length <= n && t <= n * 4) return e;
	let a = e.slice(0, n);
	return r(` held more than ${Y(n, i)}; the ones past that were dropped.`), a;
}
var hd = (e) => (t) => e ? e.record(t) : typeof t == "object" && t && !Array.isArray(t) ? t : null;
function gd(e, t, n, r = "A song") {
	let i = (e) => n?.warn(`${r}${e}`), a = pd(e, Hu, (e) => {
		let t = fd(J(e, "tick")), n = J(e, "bpm");
		if (t === null || !Gu(n)) return null;
		let r = {
			tick: t,
			bpm: Math.round(Wu(n, 20, 400) * 1e3) / 1e3
		};
		return J(e, "glide") === !0 && (r.glide = !0), r;
	}, hd(n), i, "tempo change");
	return {
		bpm: a[0]?.tick === 0 ? a.shift().bpm : t,
		changes: md(a, Array.isArray(e) ? e.length : 0, Hu, i, "tempo change")
	};
}
function _d(e, t, n, r = "A song") {
	let i = (e) => n?.warn(`${r}${e}`), a = pd(e, 256, (e) => {
		let t = fd(J(e, "tick")), n = Xu(e);
		return t === null || !n ? null : {
			tick: t,
			beats: n.beats,
			unit: n.unit
		};
	}, hd(n), i, "meter change"), o = a[0]?.tick === 0 ? a.shift() : null, s = o ? {
		beats: o.beats,
		unit: o.unit
	} : t, c = [], l = s, u = 0;
	for (let e of a) (e.beats !== l.beats || e.unit !== l.unit || (e.tick - u) % ma(l) !== 0) && (c.push(e), l = e, u = e.tick);
	return {
		timeSignature: s,
		changes: md(c, Array.isArray(e) ? e.length : 0, 256, i, "meter change")
	};
}
function vd(e, t, n = "A song") {
	let r = (e) => t?.warn(`${n}${e}`);
	return md(pd(e, ls, (e) => {
		let t = fd(J(e, "tick")), n = J(e, "depth") === void 0 ? -50 : J(e, "depth"), r = J(e, "rise") === void 0 ? os : J(e, "rise");
		return t === null || !Gu(n) || !Gu(r) ? null : {
			tick: t,
			depth: Math.round(Wu(n, -ss, ss) * 10) / 10,
			rise: Math.round(Wu(r, cs, 5) * 1e3) / 1e3
		};
	}, hd(t), r, "glide mark"), Array.isArray(e) ? e.length : 0, ls, r, "glide mark");
}
//#endregion
//#region src/state/game-normalize.ts
var yd = 128, bd = 40, xd = 1e6, X = (e, t) => Object.hasOwn(e, t) ? e[t] : void 0;
function Z(e) {
	return typeof e == "object" && e && !Array.isArray(e) ? e : null;
}
function Q(e) {
	return typeof e == "number" && Number.isFinite(e);
}
var $ = (e, t, n) => Math.min(n, Math.max(t, e));
function Sd(e) {
	if (typeof e != "string") return null;
	let t = e.trim();
	return t.length > 0 && t.length <= yd && !t.includes(":") && !Vl(t) ? t : null;
}
function Cd(e) {
	if (typeof e != "string") return null;
	let t = e.slice(0, 160).replace(/[\u0000-\u001f\u007f]/g, " ").trim(), n = Array.from(t).slice(0, bd).join("").trim();
	return n && !Vl(n) ? n : null;
}
function wd(e, t) {
	return Q(e) ? $(e, 0, t) : null;
}
function Td(e, t, n, r, i) {
	if (!Array.isArray(e)) return [];
	let a = [], o = /* @__PURE__ */ new Set(), s = Math.max(0, e.length - t);
	for (let n of e.slice(0, t)) {
		let e = Z(n), t = e ? i(e) : null;
		if (!t || o.has(t.id)) {
			s++;
			continue;
		}
		o.add(t.id), a.push(t);
	}
	return s > 0 && n(`Dropped ${s} unreadable or extra ${r}${s === 1 ? "" : "s"}.`), a;
}
function Ed(e) {
	let t = Z(e);
	if (!t) return null;
	let n = Sd(X(t, "id")), r = Cd(X(t, "name")), i = X(t, "min"), a = X(t, "max");
	if (!n || !r || !Q(i) || !Q(a)) return null;
	let o = $(i, -1e6, xd), s = $(a, -1e6, xd);
	if (!(s > o)) return null;
	let c = X(t, "step") === "whole" ? "whole" : "continuous", l = X(t, "defaultValue"), u = Q(l) ? $(l, o, s) : o;
	return c === "whole" && (u = $(Math.round(u), o, s)), {
		id: n,
		name: r,
		min: o,
		max: s,
		step: c,
		defaultValue: u,
		riseSeconds: wd(X(t, "riseSeconds"), 60) ?? 0,
		fallSeconds: wd(X(t, "fallSeconds"), 60) ?? 0,
		cushion: Q(X(t, "cushion")) ? $(X(t, "cushion"), 0, s - o) : 0
	};
}
function Dd(e, t, n) {
	if (!Array.isArray(e)) return null;
	let r = [];
	for (let i of e.slice(0, Ki.curvePoints)) {
		let e = Z(i), a = e ? X(e, "x") : void 0, o = e ? X(e, "y") : void 0;
		Q(a) && Q(o) && r.push({
			x: $(a, -1e6, xd),
			y: $(o, t, n)
		});
	}
	return r.sort((e, t) => e.x - t.x), r.length > 0 ? r : null;
}
function Od(e) {
	let t = Z(e), n = t ? Sd(X(t, "dialId")) : null, r = t ? Dd(X(t, "points"), 20, 400) : null;
	if (!t || !n || !r) return null;
	let i = {
		dialId: n,
		points: r,
		glideBeats: wd(X(t, "glideBeats"), 64) ?? 0
	};
	return X(t, "landing") === "now" && (i.landing = "now"), i;
}
function kd(e) {
	let t = Z(e), n = t ? Sd(X(t, "dialId")) : null, r = t ? Dd(X(t, "points"), -24, 24) : null;
	return t && n && r ? {
		dialId: n,
		points: r
	} : null;
}
function Ad(e, t) {
	return typeof e != "string" || e.length > 256 ? !1 : e === "track:volume" || e === "track:pan" || Ii(e) ? !0 : e.startsWith("track:send:") ? t.has(e.slice(11)) : mn(e) !== null;
}
function jd(e, t) {
	let n = Sd(X(e, "id")), r = Sd(X(e, "dialId")), i = X(e, "trackId");
	return !n || !r || typeof i != "string" || !t.trackIds.has(i) ? null : {
		id: n,
		dialId: r,
		trackId: i
	};
}
function Md(e, t) {
	let n = Z(e), r = n ? X(n, "target") : void 0, i = n ? Dd(X(n, "points"), 0, 1) : null;
	if (!n || !Ad(r, t.busIds) || !i) return null;
	if (Ii(r)) {
		let e = Sd(X(n, "id")), t = Sd(X(n, "dialId"));
		return e && t ? {
			id: e,
			dialId: t,
			target: r,
			points: i
		} : null;
	}
	let a = jd(n, t);
	return a ? {
		...a,
		target: r,
		points: i
	} : null;
}
function Nd(e) {
	let t = Z(e);
	if (!t) return null;
	let { frequency: n, Q: r } = Li, i = X(t, "frequency"), a = X(t, "Q");
	return {
		frequency: Q(i) ? $(i, n.min, n.max) : n.default,
		Q: Q(a) ? $(a, r.min, r.max) : r.default
	};
}
function Pd(e, t) {
	let n = Z(e), r = n && jd(n, t), i = n ? X(n, "threshold") : void 0;
	return !r || !Q(i) ? null : {
		...r,
		threshold: $(i, -1e6, xd),
		fadeSeconds: wd(X(n, "fadeSeconds"), 30) ?? 0
	};
}
function Fd(e, t) {
	let n = Z(e), r = n && jd(n, t), i = n ? X(n, "threshold") : void 0, a = n ? X(n, "kind") : void 0, o = n ? X(n, "to") : void 0;
	return !r || !Q(i) || typeof o != "string" || (a === "instrument" ? !t.rackIds.has(o) : a !== "pattern" || !t.patternIds.has(o)) ? null : {
		...r,
		threshold: $(i, -1e6, xd),
		kind: a,
		to: o
	};
}
function Id(e, t, n) {
	let r = Z(e);
	if (!r) return null;
	let i = {
		links: Td(X(r, "links"), Ki.links, n, "dial link", (e) => Md(e, t)),
		layers: Td(X(r, "layers"), Ki.layers, n, "layer rule", (e) => Pd(e, t)),
		swaps: Td(X(r, "swaps"), Ki.swaps, n, "swap rule", (e) => Fd(e, t))
	}, a = Od(X(r, "tempo"));
	a && (i.tempo = a);
	let o = kd(X(r, "transpose"));
	return o && (i.transpose = o), i;
}
function Ld(e) {
	return !e.tempo && !e.transpose && e.links.length === 0 && e.layers.length === 0 && e.swaps.length === 0;
}
function Rd(e) {
	return Q(e) ? $(Math.round(e), 0, zu) : null;
}
function zd(e) {
	let t = Z(e);
	if (!t) return null;
	let n = Sd(X(t, "id")), r = Cd(X(t, "name")), i = Rd(X(t, "startTick")), a = Rd(X(t, "endTick"));
	if (!n || !r || i === null || a === null) return null;
	let o = {
		id: n,
		name: r,
		startTick: i,
		endTick: Math.max(i, a)
	}, s = qo(X(t, "key"));
	return s && (o.key = s), o;
}
function Bd(e, t) {
	return Array.isArray(e) ? Td(e, Ki.sections, t, "section", zd) : null;
}
function Vd(e, t) {
	let n = Z(e);
	if (!n) return null;
	let r = Sd(X(n, "id")), i = Cd(X(n, "name")), a = X(n, "action"), o = X(n, "landing");
	if (!r || !i || !Vi.includes(a)) return null;
	let s = {
		id: r,
		name: i,
		action: a,
		landing: Hi.includes(o) ? o : "bar",
		seconds: wd(X(n, "seconds"), 30) ?? 0
	}, c = X(n, "sectionId");
	return typeof c == "string" && t.has(c) && (s.sectionId = c), s;
}
function Hd(e, t, n) {
	if (!Array.isArray(e)) return null;
	let r = /* @__PURE__ */ new Set();
	return Td(e, Ki.cues, n, "cue", (e) => {
		let n = Vd(e, t);
		return !n || r.has(n.name) ? null : (r.add(n.name), n);
	});
}
function Ud(e) {
	let t = Z(e);
	if (!t) return null;
	let n = Xi(), r = X(t, "mode"), i = X(t, "muffleHz"), a = X(t, "levelDb");
	return {
		mode: Ui.includes(r) ? r : n.mode,
		muffleHz: Q(i) ? $(i, 50, qi) : n.muffleHz,
		fadeSeconds: wd(X(t, "fadeSeconds"), 30) ?? n.fadeSeconds,
		levelDb: Q(a) ? $(a, -60, 0) : n.levelDb
	};
}
function Wd(e) {
	let t = Z(e);
	if (!t) return null;
	let n = Sd(X(t, "id")), r = Rd(X(t, "startTick")), i = X(t, "lengthTicks"), a = X(t, "root"), o = X(t, "quality");
	if (!n || r === null || r >= zu || !Q(i) || !Q(a) || !Yo(o)) return null;
	let s = {
		id: n,
		startTick: r,
		lengthTicks: $(Math.round(i), 1, zu - r),
		root: Ko(a),
		quality: o
	}, c = X(t, "bass");
	Q(c) && Ko(c) !== s.root && (s.bass = Ko(c));
	let l = X(t, "confidence");
	return Q(l) && (s.confidence = $(l, 0, 1)), s;
}
function Gd(e, t) {
	if (!Array.isArray(e)) return null;
	let n = Td(e, Xo, t, "chord", Wd).sort((e, t) => e.startTick - t.startTick), r = [];
	for (let e of n) {
		let t = r.at(-1);
		t && Zo(t) > e.startTick && (t.startTick === e.startTick ? r.pop() : r[r.length - 1] = {
			...t,
			lengthTicks: e.startTick - t.startTick
		}), r.push(e);
	}
	return r;
}
function Kd(e, t, n, r) {
	let i = Id(X(t, "rules"), n, r);
	i && !Ld(i) && (e.rules = i);
	let a = Bd(X(t, "sections"), r);
	a?.length && (e.sections = a);
	let o = Hd(X(t, "cues"), new Set((a ?? []).map((e) => e.id)), r);
	o && (e.cues = o);
	let s = Ud(X(t, "pause"));
	s && (e.pause = s);
	let c = Nd(X(t, "masterFilter"));
	c && !zi(c) && (e.masterFilter = c);
	let l = bo(X(t, "master"));
	l && !mo(l) && (e.master = l);
	let u = X(t, "destination");
	zl(u) && (e.destination = u);
	let d = Z(X(t, "shipAsAudio")), f = d ? X(d, "kbps") : void 0;
	Gi(f) && (e.shipAsAudio = { kbps: f });
	let p = qo(X(t, "key"));
	p && (e.key = p);
	let m = Gd(X(t, "chords"), r);
	m?.length && (e.chords = m);
}
//#endregion
//#region src/player/bundle.ts
var qd = "sine-sculptor-song", Jd = 10, Yd = Ki.dials, Xd = 48e3, Zd = 50331648;
function Qd(e) {
	let t = {};
	for (let { name: n, ...r } of e) !Vl(n) && !Object.hasOwn(t, n) && (t[n] = r);
	return t;
}
function $d(e) {
	return Object.entries(e).map(([e, t]) => ({
		...t,
		name: e
	}));
}
function ef(e, t, n = {}) {
	let { song: r, instruments: i } = Ts(lf(Fs(e)), t), { chords: a, master: o, destination: s, shipAsAudio: c, ...l } = r, u = new Set(i.map((e) => e.id));
	for (let n of e.rules?.swaps ?? []) {
		let r = n.kind === "instrument" && !u.has(n.to) ? t.find((e) => e.id === n.to) : void 0;
		r && (u.add(r.id), i.push(ws(r, e)));
	}
	return {
		format: qd,
		version: 10,
		name: l.name,
		song: l,
		instruments: i,
		dials: cf(df(n.dials ?? {}, []), e),
		mix: { ...go(e) }
	};
}
function tf(e) {
	let t = "";
	for (let n = 0; n < e.length; n += 32768) t += String.fromCharCode(...e.subarray(n, n + 32768));
	return btoa(t);
}
function nf(e) {
	let t = atob(e.data), n = new Uint8Array(t.length);
	for (let e = 0; e < t.length; e++) n[e] = t.charCodeAt(e);
	return n;
}
function rf(e, t, n, r) {
	let i = t.clips.map((i) => {
		let a = n || oc(i) ? [] : bc(e, i, t.clips).map((e) => ({
			...e,
			midi: Math.min(127, Math.max(0, e.midi + r))
		}));
		return {
			id: i.id,
			name: i.name,
			startTick: i.startTick,
			lengthTicks: i.lengthTicks,
			notes: a
		};
	}), { id: a, name: o, volume: s, mute: c, solo: l, role: u } = t;
	return {
		id: a,
		name: o,
		instrumentId: null,
		volume: s,
		mute: c,
		solo: l,
		...u ? { role: u } : {},
		clips: i
	};
}
function af(e, t) {
	let n = Cl(e, t), r = n.bpm === null || !(e.bpm > 0) ? 1 : n.bpm / e.bpm, i = ga(e), a = i > 0 ? as(e).barLineAtOrAfter(i) : 0, o = e.bpm * r, s = e.tempoChanges?.map((e) => ({
		...e,
		bpm: e.bpm * r
	})), c = Bo({
		bpm: o,
		...s ? { tempoChanges: s } : {}
	}).secondsBetween(0, a);
	return {
		bpm: o,
		...s ? { tempoChanges: s } : {},
		passTicks: a,
		passSeconds: c
	};
}
function of(e, t, n, r = {}) {
	let i = ef(e, t, r), a = $d(r.dials ?? {}), o = Cl(e, a), s = af(e, a), c = new Set(i.instruments.filter((e) => e.kit).map((e) => e.id)), l = i.song, u = {
		id: l.id,
		name: l.name,
		bpm: s.bpm,
		timeSignature: l.timeSignature,
		...s.tempoChanges ? { tempoChanges: s.tempoChanges } : {},
		...l.meterChanges ? { meterChanges: l.meterChanges } : {},
		loop: l.loop,
		sourcePpq: null,
		tracks: l.tracks.map((e) => rf(l, e, e.instrumentId !== null && c.has(e.instrumentId), o.transpose)),
		buses: [],
		...l.sections ? { sections: l.sections } : {},
		...l.cues ? { cues: l.cues } : {},
		...l.pause ? { pause: l.pause } : {},
		...l.key ? { key: l.key } : {}
	}, d = go(e);
	return {
		...i,
		song: u,
		instruments: [],
		dials: {},
		mix: {
			...d,
			gainDb: 0,
			limiter: !1
		},
		audio: {
			data: tf(n.bytes),
			passSeconds: n.passSeconds,
			frames: n.frames,
			preSkip: n.preSkip,
			kbps: n.kbps
		}
	};
}
function sf(e) {
	if (typeof e != "object" || !e || Array.isArray(e)) return null;
	let t = e, n = J(t, "data"), r = J(t, "passSeconds"), i = J(t, "frames"), a = J(t, "preSkip"), o = J(t, "kbps");
	return typeof n != "string" || n.length === 0 || n.length > Zd || n.length % 4 != 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(n) || !uf(r) || !(r > 0) || !Number.isInteger(i) || !(i > 0) || !Number.isInteger(a) || a < 0 || a >= 48e3 ? null : {
		data: n,
		passSeconds: r,
		frames: i,
		preSkip: a,
		kbps: uf(o) ? o : 0
	};
}
function cf(e, t) {
	let { tempo: n, transpose: r, links: i, layers: a, swaps: o } = ta(t), s = /* @__PURE__ */ new Set([
		n?.dialId,
		r?.dialId,
		...[
			...i,
			...a,
			...o
		].map((e) => e.dialId)
	]);
	return Object.fromEntries(Object.entries(e).filter(([, e]) => s.has(e.id)));
}
function lf(e) {
	return e.tracks.some((e) => e.clips.some((e) => "groove" in e)) ? {
		...e,
		tracks: e.tracks.map((e) => e.clips.some((e) => "groove" in e) ? {
			...e,
			clips: e.clips.map((e) => {
				if (!("groove" in e)) return e;
				let { groove: t, ...n } = e;
				return n;
			})
		} : e)
	} : e;
}
function uf(e) {
	return typeof e == "number" && Number.isFinite(e);
}
function df(e, t) {
	let n = {};
	if (typeof e != "object" || !e || Array.isArray(e)) return n;
	let r = /* @__PURE__ */ new Set();
	for (let i of Object.keys(e).slice(0, Yd)) {
		if (Vl(i)) continue;
		let a = J(e, i), o = typeof a == "object" && a && !Array.isArray(a) ? a : {}, s = Ed({
			id: J(o, "id") ?? i,
			...o,
			name: i
		});
		if (s && s.name === i && !r.has(s.id)) {
			r.add(s.id);
			let { name: e, ...t } = s;
			n[i] = t;
		} else t.push(`The dial "${i}" had an unreadable range, so it was ignored.`);
	}
	return n;
}
function ff(e) {
	let t = e;
	if (typeof e == "string") try {
		t = JSON.parse(e);
	} catch {
		return {
			ok: !1,
			error: "The song bundle is not valid JSON."
		};
	}
	if (typeof t != "object" || !t || Array.isArray(t)) return {
		ok: !1,
		error: "A song bundle must be a JSON object."
	};
	let n = t;
	if (J(n, "format") !== "sine-sculptor-song") return {
		ok: !1,
		error: "This file is not a Sine Sculptor song bundle."
	};
	let r = J(n, "version");
	if (!uf(r)) return {
		ok: !1,
		error: "The song bundle has no format version."
	};
	if (r > 10) return {
		ok: !1,
		error: `This bundle needs a newer player (bundle format ${r}).`
	};
	if (r !== 10) return {
		ok: !1,
		error: "This file is not a Sine Sculptor song bundle."
	};
	let i = [], a = [], o = J(n, "instruments");
	if (Array.isArray(o)) {
		let e = /* @__PURE__ */ new Set();
		for (let t of o.slice(0, Vu.rack)) {
			let n = Ll(t);
			n.ok ? e.has(n.patch.id) || (e.add(n.patch.id), a.push(n.patch)) : i.push(`An instrument was dropped: ${n.error}`);
		}
	}
	let s = rd(a.map((e) => e.id)), c = dd(J(n, "song"), s);
	if (!c) return {
		ok: !1,
		error: "The song bundle holds no readable song."
	};
	i.push(...s.warnings());
	let l = J(n, "audio"), u = l === void 0 ? null : sf(l);
	return l !== void 0 && !u ? {
		ok: !1,
		error: "The song bundle's audio could not be read."
	} : {
		ok: !0,
		bundle: {
			format: qd,
			version: 10,
			name: $u(J(n, "name"), c.name),
			song: c,
			instruments: a,
			dials: df(J(n, "dials"), i),
			mix: bo(J(n, "mix")) ?? { ...go(null) },
			...u ? { audio: u } : {}
		},
		warnings: i
	};
}
//#endregion
//#region src/player/core.ts
function pf(e) {
	return e === -Infinity || Number.isFinite(e) ? e : 0;
}
var mf = .05, hf = .005;
function gf(e) {
	let t = ga(e);
	return t <= 0 ? e : {
		...e,
		loop: {
			enabled: !0,
			startTick: 0,
			endTick: as(e).barLineAtOrAfter(t)
		}
	};
}
function _f(e) {
	return e.mode === "freeze" && e.muffleHz >= 2e4 && e.fadeSeconds === 0;
}
function vf(e) {
	let t = ga(e), { id: n, name: r, bpm: i, timeSignature: a, tempoChanges: o, meterChanges: s, loop: c, sections: l, cues: u, pause: d, key: f } = e;
	return {
		id: n,
		name: r,
		bpm: i,
		timeSignature: a,
		...o ? { tempoChanges: o } : {},
		...s ? { meterChanges: s } : {},
		loop: c,
		sourcePpq: null,
		tracks: [{
			id: "audio",
			name: "Audio",
			instrumentId: null,
			volume: 0,
			mute: !1,
			solo: !1,
			clips: [{
				id: "audio",
				name: "Audio",
				startTick: 0,
				lengthTicks: t,
				notes: []
			}]
		}],
		buses: [],
		...l ? { sections: l } : {},
		...u ? { cues: u } : {},
		...d ? { pause: d } : {},
		...f ? { key: f } : {}
	};
}
function yf(e, t, n) {
	let r = n.sampleRate / Xd, i = n.length - e.frames * r >= e.preSkip * r / 2, a = ga(t), o = Bo(t);
	return {
		buffer: n,
		lead: i ? e.preSkip / Xd : 0,
		passSeconds: e.passSeconds,
		passTicks: a > 0 ? as(t).barLineAtOrAfter(a) : 0,
		endTick: a,
		secondsAt: (e) => o.secondsAt(e)
	};
}
function bf(e, t, n = {}, r) {
	let i = n.onError ?? ((e, t) => console.error(e, t)), a = Al(e, {
		destination: t.destination,
		onError: n.onError,
		visibility: n.visibility,
		deck: r
	}), o = a.player, s = n.loop ?? !0, c = !1, l = [], u = null, d = 0, f = !1, p = !1, m = /* @__PURE__ */ new Set(), h = () => a.isPaused() ? "paused" : o.getState(), g = h(), _ = () => {
		let e = h();
		if (e !== g) {
			g = e;
			for (let t of [...m]) try {
				t(e);
			} catch (e) {
				n.onError?.("A playback listener failed.", e);
			}
		}
	};
	return o.subscribe(_), {
		load(e) {
			if (c) return {
				ok: !1,
				error: "This player has been disposed."
			};
			let n;
			try {
				n = ff(e);
			} catch {
				return {
					ok: !1,
					error: "The song bundle could not be read."
				};
			}
			if (!n.ok) return n;
			let r = n.bundle, o = r.audio ?? null, m;
			try {
				m = o && nf(o);
			} catch {
				return {
					ok: !1,
					error: "The song bundle's audio could not be read."
				};
			}
			let h = o ? vf(r.song) : r.song, g = s ? gf(h) : h;
			u = _f(ea(g)) ? null : ea(g);
			let v = ++d;
			p = !1, f = !1, a.setAudio(null), a.setGame(null, [], []), t.setMaster(r.mix);
			let y = $d(r.dials);
			return l = y.map(({ name: e, min: t, max: n, step: r }) => ({
				name: e,
				min: t,
				max: n,
				step: r
			})), a.setGame(g, r.instruments, y), a.settle(), o && m && (f = !0, a.decodeAudio(m).then((e) => {
				v !== d || c || (f = !1, a.setAudio(yf(o, h, e)), p && (p = !1, a.play(), _()));
			}, (e) => {
				v !== d || c || (f = !1, p = !1, i("This song's audio could not be decoded, so it stays silent.", e));
			})), _(), {
				ok: !0,
				warnings: n.warnings
			};
		},
		play() {
			if (!c) {
				if (f) {
					p = !0;
					return;
				}
				a.play(), _();
			}
		},
		pause() {
			c || (p = !1, a.pause(), _());
		},
		stop() {
			c || (p = !1, a.stop(), o.seek(0), _());
		},
		setDial(e, t, n) {
			c || a.setDial(e, t, n);
		},
		getDial: (e) => c ? null : a.dialValue(e),
		dials: () => l.map((e) => ({ ...e })),
		pauseTreatment: () => c || !u ? null : { ...u },
		cue: (e) => !c && a.cue(e),
		setVolume(e, n = mf) {
			c || t.setVolume(pf(e), Math.max(hf, Number.isFinite(n) ? n : 0));
		},
		setMuffle(e, t = mf) {
			c || a.setMuffle(e, t);
		},
		getState: h,
		getPositionTicks: () => o.getPositionTicks(),
		subscribe(e) {
			return m.add(e), () => void m.delete(e);
		},
		dispose() {
			c || (c = !0, d++, a.dispose(), l = [], u = null, m.clear());
		}
	};
}
//#endregion
//#region src/player/player.ts
function xf(e, t = {}) {
	let n = Mo(e, pf(t.volumeDb));
	n.output.connect(t.destination ?? e.getDestination());
	let r = bf(lo(e, { afterSafety: n.afterSafety }), {
		destination: to(n.input),
		setVolume: (t, r) => n.setVolumeDb(t, r, e.immediate()),
		setMaster: (e) => n.setMaster(e)
	}, t, ro(e));
	return {
		...r,
		output: n.output,
		dispose() {
			r.dispose(), n.dispose();
		}
	};
}
//#endregion
export { qd as BUNDLE_FORMAT, Jd as BUNDLE_VERSION, of as buildAudioBundle, ef as buildBundle, Qd as bundleDials, xf as createPlayer, $d as dialList, ff as parseBundle };
