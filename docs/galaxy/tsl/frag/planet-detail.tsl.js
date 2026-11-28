// Three.js Transpiler r183

import { abs, acos, add, atan, Break, cameraPosition, clamp, Continue, cos, cross, Discard, div, dot, exp, float, floor, Fn, fract, fwidth, If, int, length, log, Loop, mat3, max, min, mix, mod, mul, normalize, positionWorld, pow, round, screenCoordinate, select, sin, smoothstep, sqrt, step, sub, uniform, varyingProperty, vec2, vec3, vec4 } from 'three/tsl';

const vLocalPos = varyingProperty( 'vec3', 'vLocalPos' );
/* uRotation-aware world normal; avoids stuck terminator from normalWorld. */
const vRotNormal = varyingProperty( 'vec3', 'vRotNormal' );

/* Shared across all detail instances */
export const uTime = uniform( float( 0 ) );

/* Per-instance uniforms accepted as parameters for multi-instance pool rendering */

import {
	uvToSphere, hash33, gnoised, fbmd, fbmdO, fbm, fbmO, ridgedFbm, terrainHeightMixed, hexColumns,
	gerstnerWave, blackbodyRGB, craterHash33, craterNoise, craterFbm, voronoi3, distMetric3D,
	cellNoise3D, cellNoise3DDelta, crystals3D, crystals3DDelta
} from '../glsl/noise-common.tsl.js';

export const flowWarp = /*@__PURE__*/ Fn( ( [ p, s, strength ] ) => {

	const n1 = fbm( p.mul( 1.5 ).add( vec3( s.mul( 0.37 ), s.mul( 1.13 ), s.mul( 0.61 ) ) ), 0.3 );
	const n2 = fbm( p.mul( 1.5 ).add( vec3( s.mul( 1.83 ), s.mul( 0.29 ), s.mul( 1.47 ) ) ), 0.3 );
	const alpha = n1.mul( 6.2832 );
	const beta = n2.mul( 3.1416 );
	const offset = vec3( cos( alpha ).mul( cos( beta ) ), sin( beta ), sin( alpha ).mul( cos( beta ) ) );

	return p.add( offset.mul( strength ) );

}, { p: 'vec3', s: 'float', strength: 'float', return: 'vec3' } );

/* 6 Gerstner waves — mirrors bake version but with a time-animated phase.
   Dispersion-correct: big waves scroll slowly, small waves fast (speed ~ sqrt(freq)). */

export const gerstnerField = /*@__PURE__*/ Fn( ( [ sp, s, roughness, time ] ) => {

	const warpOffset = gnoised( sp.mul( 4.0 ).add( vec3( s.mul( 0.7 ) ) ) ).yzw;
	const warpedSp = normalize( sp.add( warpOffset.mul( 0.07 ).mul( roughness ) ) );
	const ampMod = add( 0.55, mul( 0.45, fbm( sp.mul( 2.0 ).add( vec3( s.mul( 1.3 ) ) ), 0.3 ) ) );
	const totalH = float( 0.0 ).toVar();
	const totalD = vec3( 0.0 ).toVar();

	Loop( { start: 0, end: 6 }, ( { i } ) => {

		const fi = float( i );
		const a1 = fract( s.mul( 0.137 ) ).mul( 6.2832 ).add( fi.mul( 2.39996 ) );
		const a2 = acos( clamp( sub( 1.0, mul( 2.0, fi ).add( 1.0 ).div( 6.0 ) ).add( fract( s.mul( add( 0.293, fi.mul( 0.179 ) ) ) ).mul( 0.25 ) ).sub( 0.125 ), - 1.0, 1.0 ) );
		const dir = normalize( vec3( cos( a1 ).mul( sin( a2 ) ), cos( a2 ), sin( a1 ).mul( sin( a2 ) ) ) );
		const freq = add( 25.0, fi.mul( 25.0 ) ).mul( add( 0.8, fract( s.mul( add( 0.417, fi.mul( 0.031 ) ) ) ).mul( 0.4 ) ) );
		const amp = roughness.mul( ampMod ).mul( 0.35 ).div( add( 1.0, fi.mul( 0.6 ) ) );
		const steep = add( 0.3, fract( s.mul( add( 0.619, fi.mul( 0.043 ) ) ) ).mul( 0.5 ) );
		const phaseNoise = gnoised( sp.mul( add( 6.0, fi.mul( 4.0 ) ) ).add( vec3( s.mul( add( 0.5, fi.mul( 0.2 ) ) ) ) ) ).x.mul( 5.5 );
		const phase = fract( s.mul( add( 0.773, fi.mul( 0.089 ) ) ) ).mul( 6.2832 ).add( phaseNoise ).add( time.mul( sqrt( freq ) ).mul( 0.4 ) );
		const w = gerstnerWave( warpedSp, dir, freq, amp, steep, phase );
		totalH.addAssign( w.x );
		totalD.addAssign( w.yzw );

	} );

	return vec4( totalH, totalD.x, totalD.y, totalD.z );

}, { sp: 'vec3', s: 'float', roughness: 'float', time: 'float', return: 'vec4' } );

export function oceanSurface( sp, s, depth, roughness, uBaseColor1, time ) {

	const gw = gerstnerField( sp, s, roughness, time );
	const waves = gw.x;
	const shallow = uBaseColor1.mul( 1.1 ).add( vec3( 0.02, 0.04, 0.03 ) );
	const mid = uBaseColor1.mul( 0.65 );
	const deep = uBaseColor1.mul( 0.3 );
	const surfaceColor = mix( shallow, mid, smoothstep( 0.0, 0.15, depth ) ).toVar();
	surfaceColor.assign( mix( surfaceColor, deep, smoothstep( 0.15, 0.35, depth ) ) );
	surfaceColor.mulAssign( add( 0.8, waves.mul( 0.5 ) ) );
	const foam = smoothstep( 0.3, 0.65, waves ).mul( roughness ).mul( 2.0 );
	surfaceColor.addAssign( vec3( foam.mul( 0.15 ) ) );
	const slope = length( gw.yzw );
	surfaceColor.mulAssign( mix( 1.0, 0.5, smoothstep( 0.2, 1.2, slope ) ) );
	const lat = abs( sp.y );
	const polarTint = mix( uBaseColor1, vec3( 0.5, 0.6, 0.7 ), 0.4 );
	surfaceColor.assign( mix( surfaceColor, polarTint, smoothstep( 0.0, 0.7, lat ).mul( 0.25 ) ) );

	return { color: surfaceColor, derivs: gw.yzw };

}

/* render* outputs are .toVar()s at their write position: a bare expression is emitted at first use and would read later reassignments */

export function renderRocky( sp, s, uSlopeness, uTemperature, uMoistureOffset, uBiomeCount, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uOceanLevel, uWarpStrength, uQ, uTerrainType, time ) {

	const octD = mix( 2.0, 4.0, uQ );
	const octLo = int( round( mix( 2.0, 3.0, uQ ) ) );
	const octHi = int( round( mix( 2.0, 4.0, uQ ) ) );
	const lat = abs( sp.y );

	/* Continent shapes — drives height for ocean/biome selection only.
	     Derivatives kept low so per-biome normals dominate surface texture. */

	const hd = terrainHeightMixed( sp.mul( 3.5 ).add( vec3( s ) ), uSlopeness, octD, uTerrainType );
	const derivs = hd.yzw.mul( 0.15 ).toVar();
	const height = hd.x.mul( 0.5 ).add( 0.5 );
	const t = float( 0.02 );

	/* Temperature: latitude cosine + noise perturbation + uTemperature
	     0 (polar) → 1 (equatorial), noise makes boundaries wiggly */

	const noisePerturb = gnoised( sp.mul( 4.0 ).add( vec3( s.mul( 1.7 ) ) ) ).x;
	const temp = cos( lat.mul( 3.14159265359 ) ).mul( 0.5 ).add( 0.5 ).add( noisePerturb.mul( 0.15 ) ).add( uTemperature ).sub( 0.5 ).toVar();
	temp.assign( clamp( temp, 0.0, 1.0 ) );

	/* Moisture: separate FBM + Hadley cell approximation
	     Dip at ~25 deg latitude creates desert belts */

	const moistureFbm = fbm( sp.mul( 2.5 ).add( vec3( s.mul( 3.1 ), s.mul( 0.7 ), s.mul( 1.9 ) ) ), 0.4 ).mul( 0.5 ).add( 0.5 );
	const hadleyD = abs( lat ).sub( 0.4 );
	const hadley = sub( 1.0, mul( 0.4, exp( mul( - 8.0, hadleyD ).mul( hadleyD ) ) ) );
	const moisture = clamp( moistureFbm.mul( hadley ).add( uMoistureOffset ), 0.0, 1.0 );

	/* Elevation for alpine/mountain override */

	const elev = height;

	/* Biome weight system — 9 biomes, each claims a temp×moisture×elevation zone.
	     uBiomeCount controls how many are active (low = 2–4 large zones, high = all 9).
	     Weights computed via smoothstep zones, then normalized. */

	const biomeScale = add( 0.3, uBiomeCount.mul( 0.7 ) );

	/* Ice/tundra/boreal are NOT scaled by biomeScale — cold biomes always
	     present on cold planets regardless of uBiomeCount setting */
	/* 1. Ice/Polar — cold, any moisture */

	const iceW = smoothstep( 0.18, 0.08, temp ).toVar();

	/* Elevation override: above snowline → ice regardless of latitude */

	const snowline = add( 0.82, noisePerturb.mul( 0.03 ) );
	iceW.assign( max( iceW, smoothstep( snowline, snowline.add( 0.03 ), elev ) ) );

	/* 2. Tundra — cold-cool transition */

	const tundraW = smoothstep( 0.05, 0.18, temp ).mul( smoothstep( 0.35, 0.22, temp ) ).toVar();

	/* 3. Boreal/Dense Forest — cool + wet */

	const borealW = smoothstep( 0.15, 0.30, temp ).mul( smoothstep( 0.45, 0.30, temp ) ).mul( smoothstep( 0.35, 0.55, moisture ) ).toVar();

	/* 4. Temperate Forest — moderate + wet */

	const tempForestW = smoothstep( 0.30, 0.45, temp ).mul( smoothstep( 0.65, 0.50, temp ) ).mul( smoothstep( 0.40, 0.60, moisture ) ).mul( biomeScale ).toVar();

	/* 5. Grassland/Plains — broad moderate-temp catch-all for drier areas */

	const grassW = smoothstep( 0.18, 0.35, temp ).mul( smoothstep( 0.80, 0.60, temp ) ).mul( sub( 1.0, smoothstep( 0.55, 0.75, moisture ) ) ).mul( biomeScale ).toVar();

	/* 6. Sandy Desert — warm-hot + dry */

	const sandDesertW = smoothstep( 0.50, 0.65, temp ).mul( smoothstep( 0.35, 0.20, moisture ) ).mul( biomeScale ).toVar();

	/* 7. Rocky Desert/Badlands — warm + mid-dry */

	const rockyDesertW = smoothstep( 0.45, 0.60, temp ).mul( smoothstep( 0.75, 0.60, temp ) ).mul( smoothstep( 0.20, 0.35, moisture ) ).mul( sub( 1.0, smoothstep( 0.40, 0.55, moisture ) ) ).mul( biomeScale ).toVar();

	/* 8. Tropical/Jungle — hot + wet */

	const tropicalW = smoothstep( 0.60, 0.80, temp ).mul( smoothstep( 0.50, 0.70, moisture ) ).mul( biomeScale ).toVar();

	/* 9. Mountains/Alpine — elevation-gated, any temp/moisture */

	const alpineThresh = add( 0.72, noisePerturb.mul( 0.04 ) );
	const mountainW = smoothstep( alpineThresh, alpineThresh.add( 0.06 ), elev ).mul( biomeScale ).toVar();

	/* Grassland acts as catch-all — prevents black gaps in unclaimed zones */

	grassW.assign( max( grassW, mul( 0.08, biomeScale ) ) );

	/* Normalize weights */

	const totalW = iceW.add( tundraW ).add( borealW ).add( tempForestW ).add( grassW ).add( sandDesertW ).add( rockyDesertW ).add( tropicalW ).add( mountainW ).add( 0.001 );
	iceW.divAssign( totalW );
	tundraW.divAssign( totalW );
	borealW.divAssign( totalW );
	tempForestW.divAssign( totalW );
	grassW.divAssign( totalW );
	sandDesertW.divAssign( totalW );
	rockyDesertW.divAssign( totalW );
	tropicalW.divAssign( totalW );
	mountainW.divAssign( totalW );

	/* Each biome: distinct noise technique + domain warp for unique visual character.
	     Domain warping shifts input coords per-biome so even similar functions diverge. */

	const col1 = uBaseColor1, col2 = uBaseColor2, col3 = uBaseColor3;
	const colGrey = vec3( dot( col3, vec3( 0.3, 0.5, 0.2 ) ) ).mul( 0.7 ).add( vec3( 0.15 ) );
	const colWarm = col3.mul( vec3( 1.2, 1.0, 0.7 ) ).add( vec3( 0.08, 0.04, 0.0 ) );
	const biomeColor = vec3( 0.0 ).toVar();
	const biomeDerivs = vec3( 0.0 ).toVar();

	/* 1. Ice: ridgedFbm cracks — sharp, linear, high contrast */

	If( iceW.greaterThan( 0.01 ), () => {

		const crack = ridgedFbm( sp.mul( 8.0 ).add( vec3( s.mul( 2.3 ) ) ), 3.5, 2.1, octLo );
		const iceHd = fbmdO( sp.mul( 4.0 ).add( vec3( s.mul( 2.3 ) ) ), 0.4, octD );
		const iceBase = mix( vec3( 0.92, 0.94, 0.98 ), uSubsurfaceColor, 0.10 );
		biomeColor.addAssign( iceW.mul( mix( iceBase, uSubsurfaceColor.mul( 0.4 ).add( vec3( 0.15 ) ), smoothstep( 0.5, 0.8, crack ) ) ) );
		biomeDerivs.addAssign( iceW.mul( iceHd.yzw ).mul( 0.5 ) );

	} );

	/* 2. Tundra: low-freq cellular noise for patchy polygonal ground */

	If( tundraW.greaterThan( 0.01 ), () => {

		const tunHd = fbmdO( sp.mul( 3.0 ).add( vec3( s.mul( 0.5 ) ) ), 0.3, octD );
		const splotch = smoothstep( 0.15, 0.45, tunHd.x.mul( 0.5 ).add( 0.5 ) );
		const bare = colGrey.mul( 0.8 ).add( vec3( 0.05, 0.03, 0.02 ) );
		const lichen = mix( col2, colGrey, 0.6 ).mul( 0.5 );
		biomeColor.addAssign( tundraW.mul( mix( bare, lichen, splotch ) ) );
		biomeDerivs.addAssign( tundraW.mul( tunHd.yzw ).mul( 0.25 ) );

	} );

	/* 3. Boreal: ridgedFbm tree clusters — sharp-edged dark patches, not smooth blobs */

	If( borealW.greaterThan( 0.01 ), () => {

		const trees = ridgedFbm( sp.mul( 5.0 ).add( vec3( s.mul( 1.1 ) ) ), 2.5, 2.0, octLo );
		const borHd = fbmdO( sp.mul( 5.0 ).add( vec3( s.mul( 1.1 ) ) ), 0.8, octD );
		const canopy = smoothstep( 0.35, 0.65, trees );
		const dark = col2.mul( 0.20 );
		const clearing = mix( colGrey, col2, 0.25 ).mul( 0.6 );
		biomeColor.addAssign( borealW.mul( mix( clearing, dark, canopy ) ) );
		biomeDerivs.addAssign( borealW.mul( borHd.yzw ).mul( 0.8 ) );

	} );

	/* 4. Temperate Forest: domain-warped fbmd for organic canopy clumps */

	If( tempForestW.greaterThan( 0.01 ), () => {

		const warpP = sp.mul( 8.0 ).add( vec3( s.mul( 1.7 ) ) );
		const warp = gnoised( warpP.mul( 0.4 ).add( vec3( s.mul( 0.3 ) ) ) ).yzw.mul( 0.6 );
		const canHd = fbmdO( warpP.add( warp ), 0.9, octD );
		const tex = canHd.x.mul( 0.5 ).add( 0.5 );
		const shade = col2.mul( 0.30 ).add( col3.mul( 0.05 ) );
		const lit = col2.mul( 0.65 ).add( vec3( 0.04 ) );
		biomeColor.addAssign( tempForestW.mul( mix( shade, lit, tex ) ) );
		biomeDerivs.addAssign( tempForestW.mul( canHd.yzw ).mul( 1.0 ) );

	} );

	/* 5. Grassland: very low freq, smooth, warm — visually flat + bright */

	If( grassW.greaterThan( 0.01 ), () => {

		const grsHd = fbmdO( sp.mul( 2.0 ).add( vec3( s.mul( 0.3 ) ) ), 0.2, octD );
		const roll = grsHd.x.mul( 0.5 ).add( 0.5 );
		const bright = colWarm.mul( 1.1 ).add( col2.mul( 0.3 ) );
		const shadow = mix( colWarm, col2, 0.4 ).mul( 0.7 );
		biomeColor.addAssign( grassW.mul( mix( shadow, bright, roll ) ) );
		biomeDerivs.addAssign( grassW.mul( grsHd.yzw ).mul( 0.15 ) );

	} );

	/* 6. Sandy Desert: anisotropic ridgedFbm dune stripes */

	If( sandDesertW.greaterThan( 0.01 ), () => {

		const duneP = sp.mul( vec3( 3.0, 12.0, 3.0 ) ).add( vec3( s.mul( 0.9 ) ) );
		const duneWarp = gnoised( duneP.mul( 0.4 ).add( vec3( s.mul( 0.3 ) ) ) ).yzw.mul( 0.6 );
		const dunes = ridgedFbm( duneP.add( duneWarp ), 3.0, 2.0, octLo );
		const duneHd = fbmdO( duneP.mul( 0.7 ), 0.6, octD );
		const ridge = colWarm.mul( 1.3 ).add( vec3( 0.12, 0.08, 0.0 ) );
		const trough = colWarm.mul( 0.65 ).add( vec3( 0.02 ) );
		biomeColor.addAssign( sandDesertW.mul( mix( trough, ridge, smoothstep( 0.25, 0.65, dunes ) ) ) );
		biomeDerivs.addAssign( sandDesertW.mul( duneHd.yzw ).mul( 1.0 ) );

	} );

	/* 7. Rocky Desert/Badlands: pow-sharpened ridgedFbm for angular mesas */

	If( rockyDesertW.greaterThan( 0.01 ), () => {

		const mesaP = sp.mul( 4.0 ).add( vec3( s.mul( 1.5 ) ) );
		const mesaWarp = gnoised( mesaP.mul( 0.4 ).add( vec3( s.mul( 0.3 ) ) ) ).yzw.mul( 0.6 );
		const mesa = ridgedFbm( mesaP.add( mesaWarp ), 3.5, 2.2, octHi ).toVar();
		mesa.assign( pow( max( 0.0, sub( 1.0, abs( mesa.sub( 0.5 ) ).mul( 2.0 ) ) ), 5.0 ) );
		const mesaHd = fbmdO( sp.mul( 5.0 ).add( vec3( s.mul( 1.5 ) ) ), 1.2, octD );
		const plateau = colGrey.mul( 0.9 ).add( colWarm.mul( 0.2 ) );
		const cliff = colGrey.mul( 0.4 );
		biomeColor.addAssign( rockyDesertW.mul( mix( plateau, cliff, mesa ) ) );
		biomeDerivs.addAssign( rockyDesertW.mul( mesaHd.yzw ).mul( 1.2 ) );

	} );

	/* 8. Tropical: domain-warped ridgedFbm for tangled dense canopy */

	If( tropicalW.greaterThan( 0.01 ), () => {

		const junP = sp.mul( 7.0 ).add( vec3( s.mul( 2.1 ) ) );
		const junWarp = gnoised( junP.mul( 0.3 ).add( vec3( s.mul( 0.8 ) ) ) ).yzw.mul( 0.8 );
		const canopy = ridgedFbm( junP.add( junWarp ), 3.0, 2.1, octLo );
		const junHd = fbmdO( junP.add( junWarp ), 0.9, octD );
		const deep = col2.mul( 0.15 );
		const top = col2.mul( 0.45 ).add( col1.mul( 0.06 ) );
		biomeColor.addAssign( tropicalW.mul( mix( deep, top, smoothstep( 0.3, 0.7, canopy ) ) ) );
		biomeDerivs.addAssign( tropicalW.mul( junHd.yzw ).mul( 1.1 ) );

	} );

	/* 9. Mountains: ridged FBM + steep slope darkening, mostly grey */

	If( mountainW.greaterThan( 0.01 ), () => {

		const mtRidge = ridgedFbm( sp.mul( 6.0 ).add( vec3( s.mul( 0.7 ) ) ), 4.5, 2.1, octHi );
		const mtHd = fbmdO( sp.mul( 6.0 ).add( vec3( s.mul( 0.7 ) ) ), uSlopeness.mul( 1.5 ), octD );
		const rock = colGrey.mul( 0.55 ).add( col3.mul( 0.08 ) );
		const peak = vec3( 0.55, 0.52, 0.48 );
		const mtCol = mix( rock, peak, smoothstep( 0.3, 0.7, mtRidge ) ).toVar();
		const mtSlope = length( mtHd.yzw );
		mtCol.mulAssign( mix( 1.0, 0.35, smoothstep( 0.15, 1.0, mtSlope.mul( uSlopeness ) ) ) );
		biomeColor.addAssign( mountainW.mul( mtCol ) );
		biomeDerivs.addAssign( mountainW.mul( mtHd.yzw ).mul( 1.5 ) );

	} );

	derivs.addAssign( biomeDerivs );

	/* Per-biome roughness */

	const roughness = iceW.mul( 0.15 ).add( tundraW.mul( 0.75 ) ).add( borealW.mul( 0.65 ) ).add( tempForestW.mul( 0.55 ) ).add( grassW.mul( 0.70 ) ).add( sandDesertW.mul( 0.85 ) ).add( rockyDesertW.mul( 0.90 ) ).add( tropicalW.mul( 0.50 ) ).add( mountainW.mul( 0.80 ) ).toVar();
	const surfaceColor = biomeColor.toVar();

	/* Ocean handling — below ocean level */

	const oceanMask = sub( 1.0, smoothstep( uOceanLevel.sub( t ), uOceanLevel.add( t ), height ) );

	/* Ice thins waterMask; the branch tests and the blend below read the un-iced oceanMask */

	const waterMask = oceanMask.toVar();

	If( oceanMask.greaterThan( 0.01 ), () => {

		const depth = max( 0.0, uOceanLevel.sub( height ) );

		/* Snapshot: derivs is overwritten with the wave derivatives next, so an alias would lose these */

		const terrainDerivs = derivs.toVar();

		/* Dampen waves for rocky planets — land constrains fetch */

		const ocean = oceanSurface( sp, s, depth, uWarpStrength.mul( 0.4 ), uBaseColor1, time );
		const oceanColor = ocean.color.toVar();
		derivs.assign( ocean.derivs );

		/* Polar ice over ocean */

		If( iceW.greaterThan( 0.3 ), () => {

			const iceGrain = gnoised( sp.mul( 20.0 ).add( vec3( s.mul( 3.0 ) ) ) ).x;
			const iceBase = mix( vec3( 0.90, 0.93, 0.97 ), uSubsurfaceColor, 0.12 );
			const ic = iceBase.mul( add( 0.9, iceGrain.mul( 0.1 ) ) );
			const iceOpacity = smoothstep( 0.3, 0.7, iceW );
			oceanColor.assign( mix( oceanColor, ic, iceOpacity ) );
			waterMask.mulAssign( sub( 1.0, iceOpacity ) );
			derivs.mulAssign( sub( 1.0, iceOpacity ) );

		} );

		If( oceanMask.greaterThan( 0.99 ), () => {

			surfaceColor.assign( oceanColor );

		} ).Else( () => {

			derivs.assign( mix( terrainDerivs, derivs, oceanMask ) );
			surfaceColor.assign( mix( surfaceColor, oceanColor, oceanMask ) );

		} );

	} ).Else( () => {

		/* Land slope darkening — only for non-ocean fragments */

		const slope = length( hd.yzw );
		surfaceColor.mulAssign( mix( 1.0, 0.55, smoothstep( 0.15, 1.2, slope.mul( uSlopeness ) ) ) );

	} );

	return { color: surfaceColor, derivs, oceanMask: waterMask, unicedOceanMask: oceanMask, roughness };

}

export function renderBarren( sp, s, uSlopeness, uBaseColor1, uBaseColor2, uQ, uTerrainType ) {

	const octD = mix( 2.0, 4.0, uQ );
	const cp = sp.add( vec3( s.mul( 0.13 ), s.mul( 0.37 ), s.mul( 0.71 ) ) );
	const height = craterFbm( cp ).toVar();
	const eps = float( 0.013 );
	const hx = craterFbm( cp.add( vec3( eps, 0.0, 0.0 ) ) );
	const hy = craterFbm( cp.add( vec3( 0.0, eps, 0.0 ) ) );
	const hz = craterFbm( cp.add( vec3( 0.0, 0.0, eps ) ) );
	const derivs = vec3( hx, hy, hz ).sub( height ).div( eps ).toVar();
	const macro = terrainHeightMixed( sp.mul( 1.5 ).add( vec3( s ) ), float( 0.3 ), octD, uTerrainType ).x.mul( 0.3 );
	height.assign( height.mul( 0.85 ).add( macro ).add( 0.08 ) );
	const brightness = mix( 0.35, 1.0, height );
	const surfaceColor = uBaseColor1.mul( brightness ).toVar();
	surfaceColor.assign( mix( surfaceColor, uBaseColor2.mul( brightness ), smoothstep( 0.3, 0.7, height ).mul( 0.35 ) ) );
	const slope = length( derivs );
	surfaceColor.mulAssign( mix( 1.0, 0.5, smoothstep( 1.0, 8.0, slope.mul( uSlopeness ) ) ) );
	const pitting = gnoised( sp.mul( 30.0 ).add( vec3( s.mul( 2.3 ) ) ) ).x;
	surfaceColor.mulAssign( add( 0.91, pitting.mul( 0.09 ) ) );
	const grain = gnoised( sp.mul( 80.0 ).add( vec3( s.mul( 4.1 ) ) ) ).x;
	surfaceColor.mulAssign( add( 0.94, grain.mul( 0.06 ) ) );

	return { color: surfaceColor, derivs };

}

/* Evaporite */

/* Cubic smoothstep → vec2( value, d/dx ) */
const evapSmoothstepD = /*@__PURE__*/ Fn( ( [ edge0, edge1, x ] ) => {

	const span = max( edge1.sub( edge0 ), 1e-5 );
	const t = clamp( x.sub( edge0 ).div( span ), 0.0, 1.0 ).toVar();

	return vec2( t.mul( t ).mul( sub( 3.0, t.mul( 2.0 ) ) ), mul( 6.0, t ).mul( sub( 1.0, t ) ).div( span ) );

}, { edge0: 'float', edge1: 'float', x: 'float', return: 'vec2' } );

/* C1 terrace of h at freq steps per unit → vec2( d(terraced)/dh, riser mask 0–1 ) */
const evapTerrace = /*@__PURE__*/ Fn( ( [ h, freq, sharpness ] ) => {

	const w = mix( 0.76, 0.22, sharpness ).toVar();
	const t = clamp( fract( h.mul( freq ) ).div( w ), 0.0, 1.0 ).toVar();
	const stepDeriv = mul( 6.0, t ).mul( sub( 1.0, t ) ).div( w );

	return vec2( mix( 1.0, stepDeriv, sharpness ), mul( 4.0, t ).mul( sub( 1.0, t ) ) );

}, { h: 'float', freq: 'float', sharpness: 'float', return: 'vec2' } );

/* Voronoi border distance → vec4( 0.5·(F2 − F1), gradient in p units pointing away from borders ) */
const evapVoronoiEdge = /*@__PURE__*/ Fn( ( [ p ] ) => {

	const n = floor( p );
	const f = fract( p );
	const d1 = float( 8.0 ).toVar();
	const d2 = float( 8.0 ).toVar();
	const v1 = vec3( 0.0 ).toVar();
	const v2 = vec3( 0.0 ).toVar();

	/* Jitter stays in 0.12–0.88, so the 27-cell search always finds F2 */

	Loop( 3, 3, 3, ( { i, j, k } ) => {

		const g = vec3( float( i ).sub( 1.0 ), float( j ).sub( 1.0 ), float( k ).sub( 1.0 ) );
		const r = g.add( fract( hash33( n.add( g ) ) ).mul( 0.76 ).add( 0.12 ) ).sub( f ).toVar();
		const d = dot( r, r ).toVar();

		If( d.lessThan( d1 ), () => {

			d2.assign( d1 );
			v2.assign( v1 );
			d1.assign( d );
			v1.assign( r );

		} ).ElseIf( d.lessThan( d2 ), () => {

			d2.assign( d );
			v2.assign( r );

		} );

	} );

	const l1 = sqrt( max( d1, 1e-6 ) );
	const l2 = sqrt( max( d2, 1e-6 ) );

	return vec4( l2.sub( l1 ).mul( 0.5 ), v1.div( l1 ).sub( v2.div( l2 ) ).mul( 0.5 ) );

}, { p: 'vec3', return: 'vec4' } );

/* rad per unit of the wind stream function; ridges run along its contours, parallel to the wind */
const YARDANG_FREQ = 120.0;

/* Yardang ridges → vec4( height 0–1, gradient ) */
const evapYardangs = /*@__PURE__*/ Fn( ( [ p, streamVal, streamGrad, seedOff ] ) => {

	const seg = gnoised( p.mul( 8.5 ).add( seedOff ) ).toVar();
	const segGrad = seg.yzw.mul( 8.5 );
	const phase1 = streamVal.mul( YARDANG_FREQ ).add( seg.x.mul( 1.9 ) );
	const phase1Grad = streamGrad.mul( YARDANG_FREQ ).add( segGrad.mul( 1.9 ) );
	const phase2 = streamVal.mul( YARDANG_FREQ * 2.05 ).sub( seg.x.mul( 2.3 ) );
	const phase2Grad = streamGrad.mul( YARDANG_FREQ * 2.05 ).sub( segGrad.mul( 2.3 ) );
	const s1 = sin( phase1 ).mul( 0.5 ).add( 0.5 ).toVar();
	const s2 = sin( phase2 ).mul( 0.5 ).add( 0.5 ).toVar();
	const ridge = s1.mul( s1 ).mul( s1 ).mul( 0.74 ).add( s2.mul( s2 ).mul( 0.26 ) ).toVar();
	const ridgeGrad = phase1Grad.mul( s1.mul( s1 ).mul( cos( phase1 ) ).mul( 1.5 * 0.74 ) )
		.add( phase2Grad.mul( s2.mul( cos( phase2 ) ).mul( 0.26 ) ) );
	const env = evapSmoothstepD( - 0.42, 0.42, seg.x ).toVar();
	const g = ridgeGrad.mul( env.x ).add( segGrad.mul( env.y ).mul( ridge ) );

	return vec4( ridge.mul( env.x ), g );

}, { p: 'vec3', streamVal: 'float', streamGrad: 'vec3', seedOff: 'vec3', return: 'vec4' } );

/* Brine suites as [ shallow, deep, shore edge, salt stain ] */
const BRINE_SUITES = [
	[ [ 0.03, 0.29, 0.31 ], [ 0.008, 0.075, 0.13 ], [ 0.62, 0.58, 0.40 ], [ 0.60, 0.72, 0.68 ] ], /* halite teal */
	[ [ 0.22, 0.41, 0.04 ], [ 0.06, 0.17, 0.025 ], [ 0.66, 0.52, 0.06 ], [ 0.66, 0.70, 0.42 ] ], /* acid green */
	[ [ 0.80, 0.64, 0.10 ], [ 0.48, 0.22, 0.03 ], [ 0.86, 0.80, 0.52 ], [ 0.82, 0.72, 0.34 ] ], /* sulfur */
	[ [ 0.30, 0.19, 0.07 ], [ 0.025, 0.018, 0.012 ], [ 0.20, 0.13, 0.07 ], [ 0.48, 0.34, 0.22 ] ], /* hydrocarbon */
	[ [ 0.76, 0.40, 0.46 ], [ 0.46, 0.08, 0.15 ], [ 0.86, 0.74, 0.72 ], [ 0.82, 0.56, 0.58 ] ], /* halophile pink */
	[ [ 0.10, 0.46, 0.64 ], [ 0.015, 0.09, 0.30 ], [ 0.70, 0.80, 0.82 ], [ 0.54, 0.68, 0.76 ] ], /* vitriol blue */
	[ [ 0.60, 0.24, 0.05 ], [ 0.24, 0.05, 0.02 ], [ 0.44, 0.11, 0.025 ], [ 0.76, 0.46, 0.30 ] ], /* rust */
];

function brineSuite( idx ) {

	const gates = BRINE_SUITES.map( ( _, i ) => i === 0 ? null : idx.greaterThan( i - 0.5 ).toVar() );
	const pick = ( k ) => BRINE_SUITES.reduce( ( acc, suite, i ) => i === 0 ? vec3( ...suite[ k ] ) : select( gates[ i ], vec3( ...suite[ k ] ), acc ), null );
	return { shallow: pick( 0 ), deep: pick( 1 ), edge: pick( 2 ), stain: pick( 3 ) };

}

/* footprint is length( fwidth( sp ) ), taken by the caller in uniform control flow:
   WGSL rejects derivatives inside branches on per-fragment values like the atlas mode */

export function renderEvaporite( sp, s, uSlopeness, uBaseColor1, uBaseColor2, uQ, uTerrainType, footprint ) {

	/* 1 while a pattern of `cycles` per unit spans ≥ 5 px, 0 by 2 px; faded patterns fall back to their mean */
	const resolve = ( cycles ) => sub( 1.0, smoothstep( 0.2, 0.5, footprint.mul( cycles ) ) );

	const seedA = vec3( sin( s.mul( 1.73 ) ).mul( 17.3 ), cos( s.mul( 2.39 ) ).mul( 19.1 ), sin( s.mul( 3.11 ).add( 1.2 ) ).mul( 15.7 ) ).toVar();
	const seedB = vec3( cos( s.mul( 2.81 ).add( 0.7 ) ).mul( 23.4 ), sin( s.mul( 1.47 ).add( 2.1 ) ).mul( 21.7 ), cos( s.mul( 3.73 ) ).mul( 18.9 ) ).toVar();
	const seedC = vec3( sin( s.mul( 4.19 ) ).mul( 11.3 ), cos( s.mul( 5.07 ) ).mul( 13.7 ), sin( s.mul( 2.63 ) ).mul( 16.1 ) ).toVar();

	/* Ridged terrain skews positive, so its basins need a higher sea line */

	const seaLevel = sin( s.mul( 0.91 ) ).mul( 0.055 ).add( 0.02 ).toVar();

	If( uTerrainType.equal( 2 ), () => {

		seaLevel.addAssign( 0.055 );

	} );

	const chemBias = sin( s.mul( 1.37 ) ).mul( 0.24 ).toVar();
	const strataFreq = cos( s.mul( 0.67 ) ).mul( 3.5 ).add( 15.0 ).toVar();
	const slopeGain = uSlopeness.mul( 0.5 ).add( 0.5 ).toVar();

	/* Macro topography: fixed octaves, so quality only adds detail on top */

	const warp = fbmdO( sp.mul( 1.75 ).add( seedA ), uSlopeness, 2.0 ).toVar();
	const macroPos = sp.mul( 1.65 ).add( warp.yzw.mul( 0.13 ) ).add( seedA.mul( 0.25 ) );
	const macro = terrainHeightMixed( macroPos, uSlopeness, 3.0, uTerrainType ).toVar();
	const basin = fbmdO( sp.mul( 3.15 ).add( seedB ), uSlopeness, 2.0 ).toVar();
	const gMacro = macro.yzw.mul( 1.65 * 0.76 ).add( basin.yzw.mul( 3.15 * 0.24 ) ).toVar();
	const relElev = macro.x.mul( 0.76 ).add( basin.x.mul( 0.24 ) ).sub( seaLevel ).toVar();

	const chemField = fbmO( sp.mul( 3.1 ).add( seedB.mul( 0.83 ) ), 1.0, 2.0 ).toVar();
	const wind = fbmdO( sp.mul( 2.35 ).add( seedC ), 1.0, 2.0 ).toVar();
	const streamVal = sp.y.add( wind.x.mul( 0.24 ) ).toVar();
	const streamGrad = vec3( 0.0, 1.0, 0.0 ).add( wind.yzw.mul( 2.35 * 0.24 ) ).toVar();
	const flatProv = fbmO( sp.mul( 6.3 ).add( seedC.mul( 0.7 ) ), 1.0, 2.0 ).toVar();

	/* Two brine suites per world, blended regionally so neighboring pools can disagree */
	const suiteA = floor( fract( s.mul( 0.731 ).add( 0.57 ) ).mul( 7.0 ) ).toVar();
	const suiteB = mod( suiteA.add( 1.0 ).add( floor( fract( s.mul( 0.529 ) ).mul( 6.0 ) ) ), 7.0 ).toVar();
	const brineA = brineSuite( suiteA );
	const brineB = brineSuite( suiteB );
	const chemMix = smoothstep( - 0.3, 0.3, warp.x.add( sin( s.mul( 2.17 ) ).mul( 0.22 ) ) ).toVar();
	const stainCol = mix( brineA.stain, brineB.stain, chemMix ).toVar();

	const shelf = evapSmoothstepD( 0.0, 0.16, relElev ).toVar();
	const derivs = gMacro.mul( shelf.x.mul( 0.78 ).add( 0.22 ).add( max( relElev, 0.0 ).mul( shelf.y ).mul( 0.78 ) ) ).toVar();

	const shoreElev = relElev.add( basin.x.mul( 0.032 ) ).toVar();
	const shoreGrad = gMacro.add( basin.yzw.mul( 3.15 * 0.032 ) ).toVar();
	const shoreTerrace = evapTerrace( shoreElev, 26.0, 0.68 ).toVar();
	const shoreBand = smoothstep( - 0.26, - 0.07, relElev ).mul( sub( 1.0, smoothstep( 0.08, 0.24, relElev ) ) ).toVar();
	const shoreRes = resolve( length( shoreGrad ).mul( 26.0 ) ).toVar();
	derivs.addAssign( shoreGrad.mul( shoreTerrace.x.sub( 1.0 ) ).mul( shoreBand.mul( 0.32 ).mul( slopeGain ).mul( shoreRes ) ) );

	const mesaElev = relElev.add( warp.x.mul( 0.038 ) ).toVar();
	const mesaGrad = gMacro.add( warp.yzw.mul( 1.75 * 0.038 ) ).toVar();
	const mesaTerrace = evapTerrace( mesaElev, strataFreq, 0.54 ).toVar();
	const highland = smoothstep( 0.06, 0.22, relElev ).toVar();
	const mesaRes = resolve( length( mesaGrad ).mul( strataFreq ) ).toVar();
	derivs.addAssign( mesaGrad.mul( mesaTerrace.x.sub( 1.0 ) ).mul( highland.mul( 0.28 ).mul( slopeGain ).mul( mesaRes ) ) );

	/* Relief before the fine layers, for the albedo slope shading below */

	const relief = length( derivs ).toVar();

	const washZone = smoothstep( - 0.14, - 0.01, relElev ).mul( sub( 1.0, smoothstep( 0.10, 0.30, relElev ) ) ).toVar();
	const washRes = resolve( 30.0 ).toVar();
	const washMask = washZone.mul( 0.12 ).toVar();

	If( washZone.greaterThan( 0.0 ).and( washRes.greaterThan( 0.0 ) ), () => {

		const channel = pow( clamp( ridgedFbm( sp.add( seedB.mul( 0.37 ) ), 3.4, 2.05, 3 ), 0.0, 1.0 ), 5.0 );
		washMask.assign( mix( 0.12, channel, washRes ).mul( washZone ) );

	} );

	const absLat = abs( sp.y );
	const latBelt = smoothstep( 0.04, 0.22, absLat ).mul( sub( 1.0, smoothstep( 0.66, 0.88, absLat ) ) );
	const yardangElev = smoothstep( - 0.05, 0.05, relElev ).mul( sub( 1.0, smoothstep( 0.24, 0.42, relElev ) ) );
	const yardangProvince = smoothstep( - 0.16, 0.24, chemBias.mul( 0.5 ).sub( chemField ) );
	const yardangMask = latBelt.mul( yardangElev ).mul( yardangProvince ).toVar();
	const yardangRes = resolve( length( streamGrad ).mul( YARDANG_FREQ / ( 2.0 * Math.PI ) ) ).toVar();
	const yardangHeight = float( 0.16 ).toVar();

	If( yardangMask.greaterThan( 0.015 ).and( yardangRes.greaterThan( 0.0 ) ), () => {

		const yf = evapYardangs( sp, streamVal, streamGrad, seedB ).toVar();
		yardangHeight.assign( mix( 0.16, yf.x, yardangRes ) );
		derivs.addAssign( yf.yzw.mul( yardangMask.mul( 0.006 ).mul( slopeGain ).mul( yardangRes ) ) );

	} );

	const basinSalt = sub( 1.0, smoothstep( - 0.02, 0.05, relElev ) );
	const playa = sub( 1.0, smoothstep( - 0.36, - 0.22, basin.x ) ).mul( sub( 1.0, smoothstep( 0.04, 0.24, relElev ) ) );
	const saltMask = max( basinSalt, playa.mul( 0.82 ) ).toVar();

	const poolReach = fract( s.mul( 0.437 ) ).mul( 0.075 );
	const poolCoord = chemField.mul( 0.105 ).sub( relElev ).sub( sub( 0.185, poolReach ) ).toVar();
	const poolMask = smoothstep( 0.0, 0.018, poolCoord ).toVar();
	const poolRim = smoothstep( - 0.052, - 0.007, poolCoord ).mul( sub( 1.0, smoothstep( - 0.003, 0.014, poolCoord ) ) ).toVar();
	const poolDepth = clamp( poolCoord.mul( 9.5 ), 0.0, 1.0 ).toVar();
	const land = sub( 1.0, poolMask ).toVar();
	const solidSalt = saltMask.mul( land ).toVar();

	/* Crust polygons crowd the halite provinces and thin out elsewhere, so pans don't tile uniformly */

	const saltRidge = float( 0.08 ).toVar();
	const saltInterior = float( 0.55 ).toVar();
	const saltDerivs = vec3( 0.0 ).toVar();

	/* Ridges are ~0.12 of a cell wide, so polygons fade out below ~12 px cells */

	const polyRes = resolve( 21.0 * 2.5 ).toVar();

	If( saltMask.greaterThan( 0.02 ).and( polyRes.greaterThan( 0.0 ) ).and( land.greaterThan( 0.0 ) ), () => {

		const polyPatch = smoothstep( - 0.2, 0.25, chemField.add( basin.x.mul( 0.6 ) ) ).mul( 0.8 ).add( 0.2 ).toVar();
		const vor1 = evapVoronoiEdge( sp.mul( 21.0 ).add( warp.yzw.mul( 0.42 ) ).add( seedA.mul( 0.5 ) ) ).toVar();
		const e1 = evapSmoothstepD( 0.0, 0.115, vor1.x ).toVar();
		const r1 = sub( 1.0, e1.x ).toVar();
		const res1 = polyRes.mul( polyPatch ).toVar();
		saltRidge.assign( mix( 0.08, r1.mul( r1 ).mul( 0.78 ), res1 ) );
		saltInterior.assign( mix( 0.55, smoothstep( 0.10, 0.32, vor1.x ), res1 ) );
		saltDerivs.assign( vor1.yzw.mul( r1.mul( e1.y ).mul( - 2.0 * 21.0 * 0.003 ).mul( res1 ) ) );

		const fineRes = smoothstep( 0.15, 0.75, uQ ).mul( resolve( 68.0 * 2.5 ) ).mul( polyPatch ).toVar();

		If( fineRes.greaterThan( 0.0 ), () => {

			const vor2 = evapVoronoiEdge( sp.mul( 68.0 ).add( warp.yzw.mul( 0.85 ) ).add( seedB.mul( 0.7 ) ) ).toVar();
			const e2 = evapSmoothstepD( 0.0, 0.13, vor2.x ).toVar();
			const r2 = sub( 1.0, e2.x ).toVar();
			saltRidge.assign( max( saltRidge, r2.mul( r2 ).mul( fineRes ) ) );
			saltDerivs.addAssign( vor2.yzw.mul( r2.mul( e2.y ).mul( - 2.0 * 68.0 * 0.00145 ).mul( fineRes ) ) );

		} );

	} );

	derivs.addAssign( saltDerivs.mul( solidSalt.mul( slopeGain ) ) );

	derivs.subAssign( gMacro.mul( poolRim.mul( 0.28 ).mul( slopeGain ) ) );

	const fineMottle = float( 0.0 ).toVar();
	const microTex = float( 0.0 ).toVar();
	const grain = float( 0.0 ).toVar();
	const midQ = smoothstep( 0.10, 0.70, uQ ).mul( resolve( 18.0 ) ).toVar();

	If( midQ.greaterThan( 0.0 ).and( land.greaterThan( 0.0 ) ), () => {

		const fineRock = fbmdO( sp.mul( 18.0 ).add( seedC ), uSlopeness, 3.0 ).toVar();
		fineMottle.assign( fineRock.x.mul( midQ ) );
		derivs.addAssign( fineRock.yzw.mul( mix( 0.0022 * 18.0, 0.0068 * 18.0, highland ).mul( midQ ).mul( slopeGain ).mul( land ) ) );

		const hiQ = smoothstep( 0.45, 1.0, uQ ).mul( resolve( 54.0 ) ).toVar();

		If( hiQ.greaterThan( 0.0 ), () => {

			const micro = gnoised( sp.mul( 54.0 ).add( seedA.mul( 1.9 ) ) ).toVar();
			microTex.assign( micro.x.mul( hiQ ) );
			derivs.addAssign( micro.yzw.mul( mix( 0.00095 * 54.0, 0.0018 * 54.0, highland ).mul( hiQ ).mul( slopeGain ).mul( land ) ) );

			const grainRes = smoothstep( 0.6, 1.0, uQ ).mul( resolve( 110.0 ) ).toVar();

			If( grainRes.greaterThan( 0.0 ), () => {

				const g = gnoised( sp.mul( 110.0 ).add( seedB.mul( 2.3 ) ) ).toVar();
				grain.assign( g.x.mul( grainRes ) );
				derivs.addAssign( g.yzw.mul( mix( 0.0004 * 110.0, 0.0007 * 110.0, highland ).mul( grainRes ).mul( slopeGain ).mul( land ) ) );

			} );

		} );

	} );

	derivs.assign( mix( derivs, derivs.mul( 0.035 ), poolMask ) );

	const rippleRes = resolve( 46.0 ).mul( poolMask ).toVar();

	If( rippleRes.greaterThan( 0.0 ), () => {

		const ripple = gnoised( sp.mul( 46.0 ).add( seedC.mul( 1.3 ) ) ).toVar();
		derivs.addAssign( ripple.yzw.mul( rippleRes.mul( 0.004 * 46.0 ) ) );

	} );

	const rockBase = mix( uBaseColor1, uBaseColor2, 0.35 ).toVar();
	const rockLum = dot( rockBase, vec3( 0.2126, 0.7152, 0.0722 ) );
	const paletteTint = mix( vec3( rockLum ), rockBase, 0.55 ).toVar();

	const dustClayCol = mix( uBaseColor1, vec3( 0.46, 0.35, 0.23 ), 0.28 ).toVar();
	const ironOxideCol = mix( uBaseColor2, vec3( 0.38, 0.13, 0.055 ), 0.48 ).toVar();
	const flatHue = mix( mix( vec3( 0.76, 0.56, 0.34 ), vec3( 0.56, 0.64, 0.52 ), smoothstep( - 0.3, 0.3, chemField.sub( flatProv ) ) ), vec3( 0.72, 0.55, 0.56 ), smoothstep( 0.1, 0.45, wind.x.sub( basin.x ) ).mul( 0.7 ) );
	const gypsumCol = mix( mix( paletteTint.mul( 0.55 ).add( vec3( 0.34, 0.31, 0.26 ) ), vec3( 0.64, 0.56, 0.45 ), 0.42 ), flatHue, 0.42 ).toVar();
	const darkSiltCol = mix( uBaseColor1, uBaseColor2, 0.6 ).mul( 0.36 ).add( vec3( 0.025, 0.02, 0.018 ) ).toVar();

	const stainAmt = smoothstep( - 0.25, 0.35, flatProv.add( basin.x.mul( 0.5 ) ) ).mul( 0.85 ).toVar();
	const haliteBrightCol = mix( mix( vec3( 0.76, 0.74, 0.69 ), paletteTint.mul( 0.4 ).add( vec3( 0.56, 0.54, 0.50 ) ), 0.42 ), stainCol, stainAmt.mul( 0.7 ) ).toVar();
	const haliteDustyCol = mix( mix( haliteBrightCol.mul( 0.84 ), flatHue, 0.4 ), stainCol.mul( 0.86 ), stainAmt.mul( 0.5 ) ).toVar();

	const strataWave = sin( mesaElev.mul( strataFreq.mul( 2.0 * Math.PI ) ).add( chemField.mul( 2.2 ) ) ).mul( 0.5 ).add( 0.5 );
	const strataBand = mix( 0.5, smoothstep( 0.25, 0.75, strataWave ), mesaRes );
	const chemWarmth = smoothstep( - 0.30, 0.35, chemField.add( chemBias ) );
	const highlandCol = mix( dustClayCol, ironOxideCol, strataBand.mul( 0.65 ).add( chemWarmth.mul( 0.25 ) ) ).toVar();

	const accentBand = smoothstep( 0.55, 0.9, sin( mesaElev.mul( strataFreq.mul( Math.PI ) ).add( flatProv.mul( 1.6 ) ).add( 1.7 ) ).mul( 0.5 ).add( 0.5 ) ).mul( mesaRes );
	highlandCol.assign( mix( highlandCol, mix( gypsumCol, stainCol, 0.45 ).mul( 0.92 ), accentBand.mul( 0.3 ) ) );

	const cliffGypsum = mesaTerrace.y.mul( smoothstep( 0.35, 0.85, sin( mesaElev.mul( 38.0 ) ).mul( 0.5 ).add( 0.5 ) ) ).mul( mesaRes );
	highlandCol.assign( mix( highlandCol, gypsumCol, cliffGypsum.mul( 0.55 ) ) );
	highlandCol.assign( mix( highlandCol, darkSiltCol, smoothstep( 0.22, 0.52, relElev ).mul( 0.3 ) ) );

	const yardangCol = mix( darkSiltCol.mul( 1.15 ), mix( dustClayCol, gypsumCol, 0.35 ), yardangHeight );
	highlandCol.assign( mix( highlandCol, yardangCol, yardangMask.mul( 0.62 ) ) );

	const shoreRing = mix( 0.5, sin( shoreElev.mul( 26.0 * 2.0 * Math.PI ) ).mul( 0.5 ).add( 0.5 ), shoreRes );
	const basinSurfaceCol = mix( gypsumCol, haliteDustyCol, sub( 1.0, smoothstep( - 0.14, 0.03, relElev ) ) ).toVar();
	const ringBandCol = mix( ironOxideCol, haliteBrightCol, shoreRing );
	const shoreRiser = mix( 0.3, shoreTerrace.y, shoreRes );
	const shorelineCol = mix( basinSurfaceCol, ringBandCol, shoreRiser.mul( 0.48 ).add( 0.18 ) );

	const surfaceColor = mix( basinSurfaceCol, highlandCol, smoothstep( - 0.02, 0.11, relElev ) ).toVar();
	surfaceColor.assign( mix( surfaceColor, shorelineCol, shoreBand.mul( 0.62 ) ) );
	surfaceColor.assign( mix( surfaceColor, mix( darkSiltCol, ironOxideCol, 0.4 ), washMask.mul( 0.55 ) ) );

	const plateDust = mix( haliteDustyCol, mix( gypsumCol, dustClayCol, 0.35 ), saltInterior.mul( 0.45 ) );
	const saltPanCol = mix( plateDust, haliteBrightCol, saltRidge.mul( 0.6 ) ).toVar();

	const damp = max( smoothstep( - 0.13, - 0.03, poolCoord ), smoothstep( 0.18, 0.5, flatProv.negate() ).mul( 0.55 ) ).toVar();
	saltPanCol.assign( mix( saltPanCol, mix( saltPanCol.mul( 0.58 ), darkSiltCol, 0.3 ), damp.mul( 0.5 ) ) );

	const streakRes = resolve( length( streamGrad ).mul( 56.0 / ( 2.0 * Math.PI ) ) );
	const streak = sin( streamVal.mul( 56.0 ).add( flatProv.mul( 5.0 ) ) ).mul( smoothstep( - 0.25, 0.3, chemField ) ).mul( streakRes );
	saltPanCol.mulAssign( add( 1.0, streak.mul( 0.06 ) ) );
	surfaceColor.assign( mix( surfaceColor, saltPanCol, solidSalt.mul( 0.86 ) ) );

	surfaceColor.mulAssign( add( 1.0, fineMottle.mul( 0.085 ).add( microTex.mul( 0.05 ) ).add( grain.mul( 0.08 ) ).mul( land ) ) );

	surfaceColor.mulAssign( sub( 1.0, smoothstep( 0.28, 0.5, grain ).mul( land ).mul( sub( 1.0, solidSalt ) ).mul( 0.22 ) ) );
	surfaceColor.addAssign( smoothstep( 0.28, 0.5, grain.negate() ).mul( solidSalt ).mul( 0.07 ) );

	/* Non-directional slope shading, the only relief the bake and the map-scale atlas show */

	surfaceColor.mulAssign( mix( 1.0, 0.7, smoothstep( 0.6, 3.0, relief.mul( uSlopeness ) ) ) );

	const edgeCol = mix( brineA.edge, brineB.edge, chemMix ).toVar();
	surfaceColor.assign( mix( surfaceColor, mix( edgeCol, haliteBrightCol, 0.25 ), poolRim.mul( 0.88 ) ) );

	const shallowBrineCol = mix( brineA.shallow, brineB.shallow, chemMix );
	const deepBrineCol = mix( brineA.deep, brineB.deep, chemMix );
	const brineCol = mix( mix( edgeCol, shallowBrineCol, smoothstep( 0.0, 0.26, poolDepth ) ), deepBrineCol, smoothstep( 0.24, 0.92, poolDepth ) );
	surfaceColor.assign( mix( surfaceColor, brineCol, poolMask ) );

	const color = clamp( surfaceColor, vec3( 0.015 ), vec3( 0.92 ) ).toVar();
	const tangentDerivs = derivs.sub( sp.mul( dot( derivs, sp ) ) ).toVar();

	return { color, derivs: tangentDerivs, oceanMask: poolMask };

}

export function renderGas( sp, s, uWarpStrength, uStormSize, uBandCount, uBaseColor1, uBaseColor2, uBaseColor3, uQ ) {

	const lat = sp.y;
	const lon = atan( sp.z, sp.x );

	/* Curl-based band warp — divergence-free flow circles latitude lines */

	const lonP = vec3( sp.x.mul( 3.0 ), sp.y.mul( 0.5 ), sp.z.mul( 3.0 ) );
	const curlN = gnoised( lonP.add( vec3( s.mul( 0.7 ), 0.0, s.mul( 1.1 ) ) ) );
	const curlWarp = curlN.w.mul( sp.x ).sub( curlN.y.mul( sp.z ) );
	const meander1 = fbm( lonP.add( vec3( s, 0.0, s.mul( 0.7 ) ) ), 0.4 );
	const meander2 = fbm( lonP.add( vec3( meander1.mul( 0.5 ).add( s.mul( 2.1 ) ) ) ), 0.35 );
	const warpedLat = lat.add( curlWarp.mul( uWarpStrength ).mul( 0.4 ) ).add( meander2.mul( 2.0 ).sub( 1.0 ).mul( uWarpStrength ).mul( 0.6 ) ).toVar();

	/* Storm count from seed — probability cascade */

	const stormCount = int( 0 ).toVar();

	If( uStormSize.greaterThan( 0.01 ), () => {

		stormCount.assign( 1 );
		const sc = fract( s.mul( 0.557 ) );

		If( sc.lessThan( 0.40 ), () => {

			stormCount.assign( 2 );

		} );

		If( sc.lessThan( 0.20 ), () => {

			stormCount.assign( 3 );

		} );

		If( sc.lessThan( 0.05 ), () => {

			stormCount.assign( add( 3, int( fract( s.mul( 0.811 ) ).mul( 5.0 ) ) ).add( 1 ) );

		} );

	} );

	/* Storms DEFLECT bands — warp warpedLat around each vortex */

	const stormEyeMask = float( 0.0 ).toVar();

	Loop( { start: 0, end: 8 }, ( { i } ) => {

		If( i.greaterThanEqual( stormCount ), () => {

			Break();

		} );

		const fi = float( i );
		const stormSeed = s.add( fi.mul( 17.31 ) );
		const center = vec2( fract( stormSeed.mul( 0.073 ) ).mul( 6.2832 ).sub( 3.1416 ), add( - 0.4, fract( stormSeed.mul( 0.031 ) ).mul( 0.8 ) ) );
		const R = uStormSize.mul( sub( 0.25, fi.mul( 0.025 ) ) );
		const dLon = lon.sub( center.x ).toVar();
		dLon.subAssign( round( dLon.div( 6.2832 ) ).mul( 6.2832 ) );
		const delta = vec2( dLon.mul( cos( center.y ) ), lat.sub( center.y ).mul( 2.0 ) );
		const r = length( delta );
		const rNoise = gnoised( sp.mul( 12.0 ).add( vec3( stormSeed.mul( 0.3 ) ) ) ).x.mul( R ).mul( 0.3 );
		const rNoisy = r.add( rNoise );
		const influence = sub( 1.0, smoothstep( R.mul( 0.5 ), R.mul( 1.3 ), rNoisy ) );

		If( influence.lessThan( 0.01 ), () => {

			Continue();

		} );

		const ring = smoothstep( 0.0, R.mul( 0.7 ), r ).mul( sub( 1.0, smoothstep( R.mul( 0.85 ), R.mul( 1.2 ), r ) ) );
		const swirlAngle = atan( delta.y, delta.x ).add( ring.mul( sub( 4.5, fi.mul( 0.5 ) ) ) );
		const deflection = sin( swirlAngle ).mul( influence ).mul( R ).mul( 1.5 );
		warpedLat.addAssign( deflection );
		const eyeDist = smoothstep( R.mul( 0.2 ), 0.0, rNoisy );
		stormEyeMask.assign( max( stormEyeMask, eyeDist.mul( influence ) ) );

	} );

	/* Kelvin-Helmholtz billows at band edges */

	const bandPhase = warpedLat.mul( uBandCount ).mul( 3.14159265359 );
	const edgeProximity = sub( 1.0, abs( cos( bandPhase ) ) ).toVar();
	edgeProximity.assign( smoothstep( 0.0, 0.4, edgeProximity ) );
	const kh = sin( lon.mul( 8.0 ).add( bandPhase.mul( 1.7 ) ) ).mul( edgeProximity ).toVar();
	kh.mulAssign( add( 0.5, mul( 0.5, fbm( sp.mul( 5.0 ).add( vec3( s.mul( 0.8 ) ) ), 0.3 ) ) ) );
	warpedLat.addAssign( kh.mul( uWarpStrength ).mul( 0.35 ) );
	const f1 = add( 0.5, fract( s.mul( 0.137 ) ).mul( 0.5 ) );
	const f2 = add( 1.1, fract( s.mul( 0.293 ) ).mul( 0.6 ) );
	const f3 = add( 1.8, fract( s.mul( 0.419 ) ).mul( 0.8 ) );
	const band1 = sin( warpedLat.mul( uBandCount ).mul( f1 ).mul( 3.14159265359 ) ).mul( 0.6 );
	const band2 = sin( warpedLat.mul( uBandCount ).mul( f2 ).mul( 3.14159265359 ).add( 1.7 ) ).mul( 0.3 );
	const band3 = sin( warpedLat.mul( uBandCount ).mul( f3 ).mul( 3.14159265359 ).add( 3.1 ) ).mul( 0.1 );
	const bands = band1.add( band2 ).add( band3 ).mul( 0.5 ).add( 0.5 ).toVar();
	const turb = fbm( vec3( sp.x.mul( 6.0 ), sp.y.mul( 0.4 ), sp.z.mul( 6.0 ) ).add( vec3( s.mul( 1.7 ) ) ), 0.3 );
	bands.addAssign( turb.mul( add( 0.04, edgeProximity.mul( 0.12 ) ) ) );
	const surfaceColor = mix( uBaseColor1, uBaseColor2, smoothstep( 0.2, 0.5, bands ) ).toVar();
	surfaceColor.assign( mix( surfaceColor, uBaseColor3, smoothstep( 0.55, 0.85, bands ) ) );

	If( stormEyeMask.greaterThan( 0.01 ), () => {

		surfaceColor.assign( mix( surfaceColor, uBaseColor3.mul( 1.3 ), stormEyeMask.mul( 0.6 ) ) );

	} );

	surfaceColor.assign( mix( surfaceColor, uBaseColor2.mul( 0.85 ), edgeProximity.mul( 0.08 ) ) );
	const bandEdge = abs( cos( warpedLat.mul( uBandCount ).mul( 3.14159265359 ) ) );
	surfaceColor.mulAssign( add( 0.82, bandEdge.mul( 0.18 ) ) );
	const derivs = curlN.yzw.toVar();
	const slope = length( curlN.yzw );
	surfaceColor.mulAssign( mix( 1.0, 0.7, smoothstep( 0.3, 1.2, slope.mul( uWarpStrength ) ) ) );

	/* Polar transition — gradual fade, band ghost bleeds through */

	const polarBlend = smoothstep( 0.45, 0.85, abs( lat ) );

	If( polarBlend.greaterThan( 0.01 ), () => {

		const polarNoise = fbm( sp.mul( 7.0 ).add( vec3( s.mul( 2.3 ) ) ), 0.5 );
		const bandGhost = sin( warpedLat.mul( uBandCount ).mul( f1 ).mul( 3.14159265359 ).mul( 0.5 ) ).mul( 0.15 );
		const polarColor = mix( uBaseColor1, uBaseColor2, polarNoise.mul( 0.35 ).add( bandGhost ).add( 0.35 ) ).toVar();
		polarColor.mulAssign( 0.88 );
		surfaceColor.assign( mix( surfaceColor, polarColor, polarBlend ) );

	} );

	return { color: surfaceColor, derivs };

}

export function renderOcean( sp, s, uSlopeness, uOceanLevel, uWarpStrength, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uQ, time ) {

	const octD = mix( 2.0, 4.0, uQ );
	const p = flowWarp( sp.mul( 3.5 ), s, 0.25 );
	const hd = fbmdO( p.add( vec3( s ) ), uSlopeness, octD );
	const height = hd.x.mul( 0.5 ).add( 0.5 );
	const t = float( 0.02 );
	const depth = max( 0.0, uOceanLevel.sub( height ) );
	const isOcean = sub( 1.0, smoothstep( uOceanLevel.sub( t ), uOceanLevel.add( t ), height ) );
	const waterMask = isOcean.toVar();
	const ocean = oceanSurface( sp, s, depth, uWarpStrength, uBaseColor1, time );
	const surfaceColor = ocean.color.toVar();
	const derivs = ocean.derivs.toVar();

	If( isOcean.lessThan( 0.99 ), () => {

		const landColor = uBaseColor2.mul( 1.2 ).add( 0.1 ).toVar();
		landColor.assign( mix( landColor, uBaseColor3, smoothstep( uOceanLevel.add( 0.05 ), uOceanLevel.add( 0.2 ), height ) ) );
		const slope = length( hd.yzw );
		landColor.mulAssign( mix( 1.0, 0.55, smoothstep( 0.25, 1.5, slope.mul( uSlopeness ) ) ) );
		surfaceColor.assign( mix( surfaceColor, landColor, sub( 1.0, isOcean ) ) );
		derivs.assign( mix( derivs, hd.yzw, sub( 1.0, isOcean ) ) );

	} );

	/* Polar ice caps */

	const lat = abs( sp.y );
	const polarNoise = fbm( sp.mul( 4.0 ).add( vec3( s.mul( 1.7 ) ) ), 0.3 ).mul( 0.1 );
	const coldness = sub( 1.0, smoothstep( 0.35, 0.75, uTemperature ) );
	const iceLine = mix( 0.97, 0.80, coldness );
	const polarIce = smoothstep( iceLine.sub( 0.04 ), iceLine.add( 0.04 ), lat.add( polarNoise ) );

	If( polarIce.greaterThan( 0.01 ), () => {

		const iceColor = mix( vec3( 0.78, 0.84, 0.90 ), vec3( 0.92, 0.95, 0.98 ), polarNoise.mul( 5.0 ).add( 0.5 ) ).toVar();
		const iceGrain = gnoised( sp.mul( 20.0 ).add( vec3( s.mul( 3.0 ) ) ) ).x;
		iceColor.mulAssign( add( 0.9, iceGrain.mul( 0.1 ) ) );
		const iceOpacity = smoothstep( 0.0, 0.3, polarIce );
		surfaceColor.assign( mix( surfaceColor, iceColor, iceOpacity ) );
		waterMask.mulAssign( sub( 1.0, iceOpacity ) );

		/* Kill wave derivatives under ice so bump normals don't ripple */

		derivs.mulAssign( sub( 1.0, iceOpacity ) );

	} );

	return { color: surfaceColor, derivs, oceanMask: waterMask };

}

export function renderIce( sp, s, uCrackScale, uBaseColor1, uBaseColor2, uBaseColor3, uSlopeness, uSubsurfaceColor, uQ, uTerrainType ) {

	const octLo = int( round( mix( 2.0, 3.0, uQ ) ) );
	const octHi = int( round( mix( 2.0, 4.0, uQ ) ) );
	const off = vec3( s.mul( 0.13 ), s.mul( 0.37 ), s.mul( 0.71 ) );

	/* Per-seed +-30% jitter on the three lineae scales so no two ice worlds crack alike */

	const fBig = add( 1.5, fract( s.mul( 0.31 ) ).sub( 0.5 ).mul( 0.9 ) );
	const fMed = add( 3.5, fract( s.mul( 0.47 ) ).sub( 0.5 ).mul( 2.1 ) );
	const fFine = add( 8.0, fract( s.mul( 0.67 ) ).sub( 0.5 ).mul( 4.8 ) );
	const bigCracks = ridgedFbm( sp.mul( fBig ).add( off ), uCrackScale.mul( 0.4 ), 2.1, octLo );
	const medCracks = ridgedFbm( sp.mul( fMed ).add( off.mul( 1.7 ) ), uCrackScale.mul( 0.8 ), 2.3, octHi );
	const fineCracks = ridgedFbm( sp.mul( fFine ).add( off.mul( 2.3 ) ), uCrackScale.mul( 1.2 ), 2.0, octLo );
	const threshVar = fbm( sp.mul( 2.0 ).add( vec3( s ) ), 0.3 ).mul( 0.08 );
	const cracks = smoothstep( add( 0.55, threshVar ), 0.80, bigCracks ).mul( 0.6 ).add( smoothstep( 0.60, 0.82, medCracks ).mul( 0.3 ) ).add( smoothstep( 0.65, 0.85, fineCracks ).mul( 0.15 ) ).toVar();
	cracks.assign( clamp( cracks, 0.0, 1.0 ) );
	const height = ridgedFbm( sp.mul( 2.5 ).add( off.mul( 0.5 ) ), 3.0, 2.2, octHi ).mul( 0.35 ).add( fbm( sp.mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.65 ) ).toVar();

	/* Terrain-type knob on base height — no-op at fractal(1) */

	const hGain = float( 1.0 ).toVar();
	If( uTerrainType.equal( 0 ), () => { hGain.assign( 0.6 ); } ).ElseIf( uTerrainType.equal( 2 ), () => { hGain.assign( 1.35 ); } );
	height.assign( height.sub( 0.5 ).mul( hGain ).add( 0.5 ) );

	const eps = float( 0.015 );
	const hx = ridgedFbm( sp.add( vec3( eps, 0.0, 0.0 ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.0, 2.2, octHi ).mul( 0.35 ).add( fbm( sp.add( vec3( eps, 0.0, 0.0 ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.65 ) );
	const hy = ridgedFbm( sp.add( vec3( 0.0, eps, 0.0 ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.0, 2.2, octHi ).mul( 0.35 ).add( fbm( sp.add( vec3( 0.0, eps, 0.0 ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.65 ) );
	const hz = ridgedFbm( sp.add( vec3( 0.0, 0.0, eps ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.0, 2.2, octHi ).mul( 0.35 ).add( fbm( sp.add( vec3( 0.0, 0.0, eps ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.65 ) );

	/* Offsets ride the same hGain transform as the center or the diff skews by a constant */

	const derivs = vec3( hx, hy, hz ).sub( 0.5 ).mul( hGain ).add( 0.5 ).sub( height ).div( eps ).toVar();
	const plateVar = fbm( sp.mul( 3.0 ).add( vec3( s.mul( 3.7 ) ) ), 0.3 );
	const surfaceColor = mix( uBaseColor1, uBaseColor2, plateVar.mul( 0.45 ).add( 0.28 ) ).toVar();
	surfaceColor.assign( mix( surfaceColor, uBaseColor3, smoothstep( 0.4, 0.7, height ).mul( 0.25 ) ) );
	surfaceColor.mulAssign( add( 0.85, clamp( height, 0.0, 1.0 ).mul( 0.25 ) ) );
	const slope = length( derivs );
	surfaceColor.mulAssign( mix( 1.0, 0.75, smoothstep( 0.15, 1.0, slope.mul( uSlopeness ) ) ) );
	const crackColor = uSubsurfaceColor.mul( 0.7 );
	surfaceColor.assign( mix( surfaceColor, crackColor, cracks ) );

	return { color: surfaceColor, derivs, iceCrackMask: cracks };

}

export function renderVolcanic( sp, s, uCrackScale, uCraterDensity, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uSlopeness, uEmissiveColor, uEmissiveIntensity, uQ, uTerrainType, uCrackPattern, time ) {

	const octLo = int( round( mix( 2.0, 3.0, uQ ) ) );
	const octHi = int( round( mix( 2.0, 4.0, uQ ) ) );
	const off = vec3( s.mul( 0.17 ), s.mul( 0.41 ), s.mul( 0.63 ) );

	/* Lava churn — warp crack coordinates so fissures ooze and shift */

	const churnT = time.mul( 0.15 );
	const churnOff = vec3( fbm( sp.mul( 1.5 ).add( vec3( churnT, 0.0, s ) ), 0.3 ).mul( 0.12 ), 0.0, fbm( sp.mul( 1.5 ).add( vec3( s, churnT.mul( 0.7 ), 0.0 ) ), 0.3 ).mul( 0.12 ) );

	/* Per-seed fissure frequency/lacunarity jitter + tectonic shear so no two hot
	   worlds share the same crack network at a different zoom */

	const freqBig = uCrackScale.mul( add( 1.4, fract( s.mul( 0.29 ) ).mul( 0.8 ) ) );
	const freqMed = uCrackScale.mul( add( 3.0, fract( s.mul( 0.53 ) ).mul( 2.5 ) ) );
	const freqFine = uCrackScale.mul( add( 7.0, fract( s.mul( 0.71 ) ).mul( 5.0 ) ) );
	const lacBig = add( 1.9, fract( s.mul( 0.41 ) ).mul( 0.6 ) );
	const crackAngle = fract( s.mul( 0.61 ) ).mul( 6.2832 );
	const crackDir = vec3( cos( crackAngle ), 0.0, sin( crackAngle ) );
	const sheared = sp.add( crackDir.mul( dot( sp, crackDir ) ).mul( 0.6 ) );

	/* Crack family — 0 ridged fissures / 1 hex basalt columns / 2 shattered plates */

	const bigFissures = float( 0.0 ).toVar();
	const medFissures = float( 0.0 ).toVar();
	const fineFissures = float( 0.0 ).toVar();

	If( uCrackPattern.equal( 1 ), () => {

		bigFissures.assign( hexColumns( sheared.add( off ).add( churnOff ), freqBig, s ) );
		medFissures.assign( hexColumns( sheared.add( off.mul( 1.5 ) ).add( churnOff ), freqMed, s.add( 3.0 ) ) );
		fineFissures.assign( hexColumns( sheared.add( off.mul( 2.1 ) ), freqFine, s.add( 7.0 ) ) );

	} ).ElseIf( uCrackPattern.equal( 2 ), () => {

		/* Seed-rotate the domain and pick a non-axis-aligned metric per body (0 euclidean
		   / 3 triangular) so plates read as organic fractures, not a square grid. Metric
		   must be a concrete int, not a bare int(2) literal — Naga rejects abstract compares. */

		const plateMetric = int( round( fract( s.mul( 0.47 ) ) ) ).mul( int( 3 ) ).toVar();
		const rotA = fract( s.mul( 0.37 ) ).mul( 6.2832 );
		const rotB = fract( s.mul( 0.19 ) ).mul( 6.2832 );
		const cA = cos( rotA );
		const sA = sin( rotA );
		const cB = cos( rotB );
		const sB = sin( rotB );
		const rY = vec3( sheared.x.mul( cA ).add( sheared.z.mul( sA ) ), sheared.y, sheared.z.mul( cA ).sub( sheared.x.mul( sA ) ) );
		const plateP = vec3( rY.x, rY.y.mul( cB ).add( rY.z.mul( sB ) ), rY.z.mul( cB ).sub( rY.y.mul( sB ) ) );
		const plate = crystals3D( plateP.mul( freqBig ).add( off ), 0.85, plateMetric, s );
		const plateEdge = sub( 1.0, clamp( plate.w.mul( 4.0 ), 0.0, 1.0 ) );
		bigFissures.assign( plateEdge );
		medFissures.assign( plateEdge.mul( 0.85 ) );
		fineFissures.assign( plateEdge.mul( 0.7 ) );

	} ).Else( () => {

		bigFissures.assign( ridgedFbm( sheared.add( off ).add( churnOff ), freqBig, lacBig, octLo ) );
		medFissures.assign( ridgedFbm( sheared.add( off.mul( 1.5 ) ).add( churnOff ), freqMed, 2.3, octHi ) );
		fineFissures.assign( ridgedFbm( sheared.add( off.mul( 2.1 ) ), freqFine, 2.0, octLo ) );

	} );

	const height = ridgedFbm( sp.mul( 2.5 ).add( off.mul( 0.5 ) ), 3.5, 2.2, octHi ).mul( 0.55 ).add( fbm( sp.mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.45 ) ).toVar();

	/* Terrain-type knob on base height — smooth flattens, ridged exaggerates; no-op at fractal(1) */

	const hGain = float( 1.0 ).toVar();
	If( uTerrainType.equal( 0 ), () => { hGain.assign( 0.6 ); } ).ElseIf( uTerrainType.equal( 2 ), () => { hGain.assign( 1.35 ); } );
	height.assign( height.sub( 0.5 ).mul( hGain ).add( 0.5 ) );

	const calderaThresh = add( 0.45, fract( s.mul( 0.83 ) ).mul( 0.2 ) );
	const caldera = smoothstep( calderaThresh, calderaThresh.add( 0.3 ), height ).mul( add( 0.15, fract( s.mul( 0.19 ) ).mul( 0.2 ) ) );
	const threshVar = fbm( sp.mul( 2.0 ).add( vec3( s.mul( 0.7 ) ) ), 0.3 ).mul( 0.06 );
	const cracks = smoothstep( add( 0.68, threshVar ), 0.88, bigFissures ).mul( 0.55 ).add( smoothstep( 0.71, 0.89, medFissures ).mul( 0.30 ) ).add( smoothstep( 0.75, 0.90, fineFissures ).mul( 0.15 ) ).add( caldera ).toVar();
	cracks.assign( clamp( cracks, 0.0, 1.0 ) );

	/* The finite-diff below skips craters, so it must difference against the crater-free height */
	const bumpHeight = height.toVar();

	/* mix( h, c, 0 ) is exactly h for finite c, so skipping at zero density changes nothing */

	If( uCraterDensity.notEqual( 0.0 ), () => {

		const craters = craterFbm( sp.mul( 1.2 ).add( off.mul( 0.3 ) ) );
		const craterBlend = uCraterDensity.mul( 0.3 );
		height.assign( mix( height, craters, craterBlend ) );

	} );

	/* Skip craterFbm in finite-diff — too expensive per-frame (375 loops × 3 axes) */

	const eps = float( 0.015 );
	const hx = ridgedFbm( sp.add( vec3( eps, 0.0, 0.0 ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.5, 2.2, octHi ).mul( 0.55 ).add( fbm( sp.add( vec3( eps, 0.0, 0.0 ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.45 ) );
	const hy = ridgedFbm( sp.add( vec3( 0.0, eps, 0.0 ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.5, 2.2, octHi ).mul( 0.55 ).add( fbm( sp.add( vec3( 0.0, eps, 0.0 ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.45 ) );
	const hz = ridgedFbm( sp.add( vec3( 0.0, 0.0, eps ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.5, 2.2, octHi ).mul( 0.55 ).add( fbm( sp.add( vec3( 0.0, 0.0, eps ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.45 ) );

	/* Offsets ride the same hGain transform as the center or the diff skews by a constant */

	const derivs = vec3( hx, hy, hz ).sub( 0.5 ).mul( hGain ).add( 0.5 ).sub( bumpHeight ).div( eps ).toVar();
	const plateVar = fbm( sp.mul( 3.0 ).add( vec3( s.mul( 2.9 ) ) ), 0.3 );
	const rock = mix( uBaseColor1, uBaseColor2, plateVar.mul( 0.3 ).add( 0.35 ) ).toVar();
	rock.assign( mix( rock, uBaseColor3, smoothstep( 0.5, 0.8, height ).mul( 0.2 ) ) );
	const darkening = select( uTemperature.greaterThan( 0.5 ), 0.25, 0.85 );
	const heightRange = select( uTemperature.greaterThan( 0.5 ), 0.35, 0.15 );
	rock.mulAssign( darkening.add( clamp( height, 0.0, 1.0 ).mul( heightRange ) ) );
	const slope = length( derivs );
	const slopeDark = select( uTemperature.greaterThan( 0.5 ), 0.5, 0.82 );
	rock.mulAssign( mix( 1.0, slopeDark, smoothstep( 0.15, 1.0, slope.mul( uSlopeness ) ) ) );
	const pitting = gnoised( sp.mul( 25.0 ).add( vec3( s.mul( 2.3 ) ) ) ).x;
	const pitAmt = select( uTemperature.greaterThan( 0.5 ), 0.15, 0.06 );
	rock.mulAssign( sub( 1.0, pitAmt ).add( pitting.mul( pitAmt ) ) );
	const hotEdge = smoothstep( 0.0, 0.6, cracks );

	/* Per-seed +-10% tint jitter so hot worlds' lava glow isn't identical */

	const tintJit = vec3( add( 0.9, fract( s.mul( 0.37 ) ).mul( 0.2 ) ), add( 0.9, fract( s.mul( 0.53 ) ).mul( 0.2 ) ), add( 0.9, fract( s.mul( 0.71 ) ).mul( 0.2 ) ) );
	const edgeTint = select( uTemperature.greaterThan( 0.5 ), vec3( 1.0, 0.85, 0.3 ), vec3( 0.6, 0.9, 1.0 ) ).mul( tintJit );
	const midTint = select( uTemperature.greaterThan( 0.5 ), vec3( 1.0, 0.55, 0.1 ), vec3( 0.3, 0.7, 0.95 ) ).mul( tintJit );
	const lavaCore = uEmissiveColor.mul( add( 1.2, uEmissiveIntensity ) );
	const lavaMid = mix( uEmissiveColor, midTint, 0.4 ).mul( add( 0.9, uEmissiveIntensity ) );
	const lavaEdge = mix( uEmissiveColor, edgeTint, 0.5 ).mul( uEmissiveIntensity );
	const streaks = fbm( sp.mul( 6.0 ).add( vec3( s.mul( 1.7 ) ) ), 0.4 );
	const lavaColor = mix( lavaEdge, lavaMid, smoothstep( 0.2, 0.5, hotEdge ) ).toVar();
	lavaColor.assign( mix( lavaColor, lavaCore, smoothstep( 0.5, 0.9, hotEdge ) ) );
	lavaColor.addAssign( edgeTint.mul( streaks ).mul( 0.15 ).mul( cracks ) );
	const surfaceColor = mix( rock, lavaColor, cracks );

	return { color: surfaceColor, derivs, volcanicCrackMask: cracks };

}

export function renderCrystalline( sp, s, uCrackScale, uCrystalMetric, uBaseColor1, uBaseColor2, uBaseColor3, uBulbosity, uSubsurfaceColor, uQ ) {

	const p = sp.mul( uCrackScale ).add( vec3( s ) );

	/* Primary crystal layer — dual-cell intersection creates cleavage planes */

	const crystalDelta = vec3( 0.0 ).toVar();
	const cr = crystals3D( p, 0.85, uCrystalMetric, s );
	const crystalVal = cr.x;
	const f1 = cr.y;
	const cellId = cr.z;
	const edgeDist = cr.w;

	/* Secondary layer at finer scale for internal fracture detail */

	const cr2 = crystals3D( p.mul( 2.3 ).add( vec3( s.mul( 0.7 ) ) ), 0.85, uCrystalMetric, s.add( 11.0 ) );

	/* Per-cell color — tight hue variation + per-crystal brightness/saturation */

	const cellHue = fract( sin( cellId.mul( 127.1 ) ).mul( 43758.5453 ) );
	const cellColor = mix( uBaseColor1, uBaseColor2, smoothstep( 0.28, 0.38, cellHue ) ).toVar();
	cellColor.assign( mix( cellColor, uBaseColor3, smoothstep( 0.62, 0.72, cellHue ) ) );
	const cellBright = fract( sin( cellId.mul( 43.7 ) ).mul( 12345.6789 ) );
	cellColor.mulAssign( add( 0.82, cellBright.mul( 0.36 ) ) );

	/* Growth banding from dual-layer crystal value — angular contours instead
	     of circular f1 rings, since the two-cell intersection is inherently sharp. */

	const bandNoise = fbm( sp.mul( 3.0 ).add( vec3( s ) ), 0.2 ).mul( 0.15 );
	const bandPattern = fract( crystalVal.mul( 6.0 ).add( cr2.x.mul( 3.0 ) ).add( bandNoise ) );
	const band = smoothstep( 0.0, 0.3, bandPattern ).mul( smoothstep( 1.0, 0.5, bandPattern ) );
	const bandBright = mix( 0.85, 1.15, band );

	/* uBulbosity > 0.5 → bright cores, dark edges; < 0.5 → dark cores, bright edges */

	const radialGrad = smoothstep( 0.0, 0.5, crystalVal );
	const coreDark = mix( bandBright, bandBright.mul( 0.78 ), radialGrad.mul( step( uBulbosity, 0.5 ) ) );
	const coreLight = mix( bandBright.mul( 0.78 ), bandBright, radialGrad.mul( step( 0.5, uBulbosity ) ) );
	const brightness = mix( coreDark, coreLight, step( 0.5, uBulbosity ) );
	cellColor.mulAssign( brightness );

	/* Sharp facet edges — primary cleavage + secondary fractures */

	const primaryEdge = smoothstep( 0.0, 0.04, edgeDist );
	const secondaryEdge = smoothstep( 0.0, 0.06, cr2.w );
	const combinedEdge = primaryEdge.mul( mix( 1.0, secondaryEdge, 0.4 ) );

	/* Edge tinting — subsurface color shows at boundaries */

	const edgeColor = mix( cellColor.mul( 0.35 ), uSubsurfaceColor.mul( 0.4 ), 0.5 );
	const surfaceColor = mix( edgeColor, cellColor, combinedEdge ).toVar();
	const glowMask = sub( 1.0, primaryEdge ).add( sub( 1.0, secondaryEdge ).mul( 0.3 ) ).toVar();
	glowMask.assign( clamp( glowMask, 0.0, 1.0 ) );
	const crystalEdgeMask = sub( 1.0, combinedEdge ).toVar();
	const crystalGlowMask = glowMask.toVar();

	/* Crystal interior — secondary pattern modulates brightness */

	const interior = crystalVal.mul( 0.5 ).add( cr2.x.mul( 0.3 ) );
	surfaceColor.mulAssign( add( 0.92, interior.mul( 0.2 ) ) );

	/* Derivatives from primary cell for normal perturbation */

	const derivs = crystalDelta.mul( 2.5 ).toVar();

	return { color: surfaceColor, derivs, crystalEdgeMask, crystalGlowMask };

}

export function renderFungal( sp, s, uWarpStrength, uSlopeness, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uCrackScale, uQ, time ) {

	const octD = mix( 2.0, 4.0, uQ );

	/* Dual flow-warped terrain — colordodge-derived organic continent shapes */

	const wp1 = flowWarp( sp.mul( 2.5 ), s, uWarpStrength );
	const wp2 = flowWarp( sp.mul( 1.8 ), s.add( 7.31 ), uWarpStrength.mul( 0.7 ) );
	const hd1 = fbmdO( wp1.add( vec3( s.mul( 0.31 ) ) ), uSlopeness, octD );
	const terrain1 = clamp( hd1.x.mul( 0.5 ).add( 0.5 ).sub( 0.5 ).mul( 2.0 ).add( 0.5 ), 0.0, 1.0 );
	const terrain2 = fbm( wp2.add( vec3( s.mul( 1.73 ) ) ), 0.3 ).mul( 0.5 ).add( 0.5 );
	const derivs = hd1.yzw.toVar();
	const height = terrain1.mul( 0.65 ).add( terrain2.mul( 0.35 ) );

	/* Dual-noise color mapping — wide hue rotation between colors creates
	     colordodge-style splotch variety. 4th color synthesized from complement
	     of color1+color3 midpoint for extra variety without a new uniform. */

	const color4 = uBaseColor1.add( uBaseColor3 ).mul( 0.5 ).toVar();
	color4.assign( vec3( 1.0 ).sub( color4 ) );
	color4.assign( mix( color4, uBaseColor2, 0.3 ) );
	const surfaceColor = mix( uBaseColor1, uBaseColor2, smoothstep( 0.15, 0.50, terrain1 ) ).toVar();
	surfaceColor.assign( mix( surfaceColor, uBaseColor3, smoothstep( 0.45, 0.80, terrain2 ) ) );
	const crossNoise = terrain1.mul( 0.6 ).add( terrain2.mul( 0.4 ) );
	surfaceColor.assign( mix( surfaceColor, color4, smoothstep( 0.55, 0.85, crossNoise ).mul( 0.45 ) ) );
	surfaceColor.mulAssign( add( 0.75, height.mul( 0.35 ) ) );

	/* Water pools in terrain lows — higher threshold = more coverage */

	const poolDepth = max( 0.0, sub( 0.45, height ) );
	const poolMask = smoothstep( 0.0, 0.12, poolDepth );

	If( poolMask.greaterThan( 0.01 ), () => {

		const poolColor = uSubsurfaceColor.mul( 0.6 ).add( uBaseColor1.mul( 0.2 ) );
		surfaceColor.assign( mix( surfaceColor, poolColor, poolMask.mul( 0.7 ) ) );

	} );

	const oceanMask = poolMask.toVar();

	/* Mycelium network — domain-warped ridgedFbm for organic branching */

	const veinOff = vec3( s.mul( 0.17 ), s.mul( 0.41 ), s.mul( 0.63 ) );
	const churnT = time.mul( 0.04 );
	const animOff = vec3( fbm( sp.mul( 0.8 ).add( vec3( churnT, 0.0, s ) ), 0.3 ).mul( 0.06 ), 0.0, fbm( sp.mul( 0.8 ).add( vec3( s, churnT.mul( 0.6 ), 0.0 ) ), 0.3 ).mul( 0.06 ) );

	/* Route veins through terrain via fbm domain warp */

	const veinWarpN1 = fbm( sp.mul( uCrackScale ).mul( 0.7 ).add( vec3( s.mul( 0.9 ) ) ), 0.3 );
	const veinWarpN2 = fbm( sp.mul( uCrackScale ).mul( 0.7 ).add( vec3( s.mul( 1.6 ) ) ), 0.3 );
	const veinWarped = sp.mul( uCrackScale ).add( vec3( veinWarpN1, 0.0, veinWarpN2 ).mul( 0.4 ) ).add( animOff );
	const primaryVeins = ridgedFbm( veinWarped.add( veinOff ), 2.5, 2.1, int( round( mix( 2.0, 3.0, uQ ) ) ) );
	const secondaryVeins = ridgedFbm( sp.mul( uCrackScale ).mul( 2.3 ).add( veinOff.mul( 1.7 ) ).add( animOff ), 1.8, 2.3, int( round( mix( 2.0, 4.0, uQ ) ) ) );
	const threshVar = fbm( sp.mul( 1.5 ).add( vec3( s ) ), 0.3 ).mul( 0.06 );
	const veins = smoothstep( add( 0.75, threshVar ), 0.92, primaryVeins ).mul( 0.6 ).add( smoothstep( 0.78, 0.93, secondaryVeins ).mul( 0.3 ) ).toVar();
	veins.assign( clamp( veins, 0.0, 1.0 ) );

	/* Bioluminescent pulse traveling along vein ridges */

	const pulseFreq = add( 8.0, fract( s.mul( 0.37 ) ).mul( 12.0 ) );
	const pulseSpeed = add( 0.8, fract( s.mul( 0.71 ) ).mul( 1.2 ) );
	const pulse = sin( primaryVeins.mul( pulseFreq ).sub( time.mul( pulseSpeed ) ) ).mul( 0.5 ).add( 0.5 ).toVar();
	pulse.assign( smoothstep( 0.4, 0.9, pulse ).mul( veins ) );
	const fungalVeinMask = veins.toVar();
	const fungalGlowMask = pulse.toVar();

	/* Dark substrate between veins */

	surfaceColor.assign( mix( surfaceColor, uSubsurfaceColor.mul( 0.15 ), veins.mul( 0.5 ) ) );

	/* Slope darkening from terrain derivatives */

	const slope = length( derivs );
	surfaceColor.mulAssign( mix( 1.0, 0.6, smoothstep( 0.15, 1.0, slope.mul( uSlopeness ) ) ) );

	return { color: surfaceColor, derivs, oceanMask, fungalVeinMask, fungalGlowMask };

}

/* Cook-Torrance GGX BRDF — replaces old wrap+Blinn-Phong */

export const DistributionGGX = /*@__PURE__*/ Fn( ( [ NdotH, roughness ] ) => {

	const a = roughness.mul( roughness );
	const a2 = a.mul( a );
	const d = NdotH.mul( NdotH ).mul( a2.sub( 1.0 ) ).add( 1.0 );

	return a2.div( max( mul( 3.14159265359, d ).mul( d ), 1e-7 ) );

} );

export const GeometrySchlickGGX = /*@__PURE__*/ Fn( ( [ NdotV, roughness ] ) => {

	const r = roughness.add( 1.0 );
	const k = r.mul( r ).div( 8.0 );

	return NdotV.div( NdotV.mul( sub( 1.0, k ) ).add( k ) );

} );

export const GeometrySmith = /*@__PURE__*/ Fn( ( [ NdotV, NdotL, roughness ] ) => {

	return GeometrySchlickGGX( max( NdotV, 0.001 ), roughness ).mul( GeometrySchlickGGX( max( NdotL, 0.001 ), roughness ) );

} );

export const fresnelSchlick = /*@__PURE__*/ Fn( ( [ cosTheta, F0 ] ) => {

	return F0.add( sub( 1.0, F0 ).mul( pow( clamp( sub( 1.0, cosTheta ), 0.0, 1.0 ), 5.0 ) ) );

} );

export const main = /*@__PURE__*/ Fn( ( [
	uSeed, uPlanetMode, uSlopeness, uOceanLevel, uTemperature, uCraterDensity, uSpecular,
	uBaseColor1, uBaseColor2, uBaseColor3, uAtmoIntensity, uAtmoTint,
	uBandCount, uWarpStrength, uStormSize,
	uCrackScale, uSubsurfaceColor, uEmissiveIntensity, uEmissiveColor, uBulbosity,
	uRoughness, uMetalness, uCrystalMetric, uMoistureOffset, uBiomeCount,
	uRotation, uLightDir, uLodDist, uFadeIn, uOpacity,
	uCloudCover, uCloudColor, uStorminess, uQuality, uTerrainType, uCrackPattern
] ) => {

	/* Before the discard: Firefox keeps WGSL's derivative uniformity check, and a discard breaks uniformity */

	const footprint = length( fwidth( normalize( vLocalPos ) ) ).toVar();

	/* IGN discard complementary to planet-atlas.tsl.js — atlas keeps ign >= fade,
	   detail keeps ign < fade. Early exit skips the whole procedural pipeline. */
	const ign = fract( float( 52.9829189 ).mul(
		fract( float( 0.06711056 ).mul( screenCoordinate.x )
			.add( float( 0.00583715 ).mul( screenCoordinate.y ) ) ) ) );
	If( ign.greaterThanEqual( uFadeIn ), () => { Discard(); } );

	/* vLocalPos is body-local — texture sticks to surface, geometry rotation is separate */

	const rotated = normalize( vLocalPos );
	const s = fract( uSeed.mul( 0.00000013 ) ).mul( 100.0 );

	/* LOD tiers — 0 = closest, 1 = at activation boundary.
	     Features fade in progressively as camera approaches. */

	const lod = smoothstep( 6.0, 16.0, uLodDist );
	const lodClose = lod.lessThan( 0.5 );
	const lodMedium = lod.lessThan( 0.75 );

	/* Animated churn for gas/ocean — skip at far LOD */

	const sp = rotated.toVar();
	const isFluid = uPlanetMode.equal( 2 ).or( uPlanetMode.equal( 3 ) );

	If( lodMedium.and( isFluid ), () => {

		const churnT = uTime.mul( 0.25 );
		const churnN = gnoised( sp.mul( 3.0 ).add( vec3( churnT.mul( 0.7 ), churnT.mul( 0.3 ), churnT.negate().mul( 0.5 ) ) ) );
		sp.x.addAssign( churnN.y.mul( 0.07 ) );
		sp.z.addAssign( churnN.z.mul( 0.07 ) );

	} );

	const detailDerivs = vec3( 0.0 ).toVar();
	const oceanMask = float( 0.0 ).toVar();
	const iceCrackMask = float( 0.0 ).toVar();
	const volcanicCrackMask = float( 0.0 ).toVar();
	const fungalVeinMask = float( 0.0 ).toVar();
	const fungalGlowMask = float( 0.0 ).toVar();
	const crystalEdgeMask = float( 0.0 ).toVar();
	const crystalGlowMask = float( 0.0 ).toVar();

	/* -1 = unset, use uRoughness */

	const biomeRoughness = float( - 1.0 ).toVar();
	const surfaceColor = vec3( 0.0 ).toVar();

	If( uPlanetMode.equal( 0 ), () => {

		const r = renderRocky( sp, s, uSlopeness, uTemperature, uMoistureOffset, uBiomeCount, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uOceanLevel, uWarpStrength, uQuality, uTerrainType, uTime );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		oceanMask.assign( r.oceanMask );
		biomeRoughness.assign( r.roughness );

	} ).ElseIf( uPlanetMode.equal( 1 ), () => {

		const r = renderBarren( sp, s, uSlopeness, uBaseColor1, uBaseColor2, uQuality, uTerrainType );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );

	} ).ElseIf( uPlanetMode.equal( 2 ), () => {

		const r = renderGas( sp, s, uWarpStrength, uStormSize, uBandCount, uBaseColor1, uBaseColor2, uBaseColor3, uQuality );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );

	} ).ElseIf( uPlanetMode.equal( 3 ), () => {

		const r = renderOcean( sp, s, uSlopeness, uOceanLevel, uWarpStrength, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uQuality, uTime );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		oceanMask.assign( r.oceanMask );

	} ).ElseIf( uPlanetMode.equal( 4 ), () => {

		const r = renderIce( sp, s, uCrackScale, uBaseColor1, uBaseColor2, uBaseColor3, uSlopeness, uSubsurfaceColor, uQuality, uTerrainType );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		iceCrackMask.assign( r.iceCrackMask );

	} ).ElseIf( uPlanetMode.equal( 5 ), () => {

		const r = renderVolcanic( sp, s, uCrackScale, uCraterDensity, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uSlopeness, uEmissiveColor, uEmissiveIntensity, uQuality, uTerrainType, uCrackPattern, uTime );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		volcanicCrackMask.assign( r.volcanicCrackMask );

	} ).ElseIf( uPlanetMode.equal( 6 ), () => {

		const r = renderCrystalline( sp, s, uCrackScale, uCrystalMetric, uBaseColor1, uBaseColor2, uBaseColor3, uBulbosity, uSubsurfaceColor, uQuality );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		crystalEdgeMask.assign( r.crystalEdgeMask );
		crystalGlowMask.assign( r.crystalGlowMask );

	} ).ElseIf( uPlanetMode.equal( 7 ), () => {

		const r = renderFungal( sp, s, uWarpStrength, uSlopeness, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uCrackScale, uQuality, uTime );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		oceanMask.assign( r.oceanMask );
		fungalVeinMask.assign( r.fungalVeinMask );
		fungalGlowMask.assign( r.fungalGlowMask );

	} ).ElseIf( uPlanetMode.equal( 9 ), () => {

		const r = renderEvaporite( sp, s, uSlopeness, uBaseColor1, uBaseColor2, uQuality, uTerrainType, footprint );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		oceanMask.assign( r.oceanMask );

	} ).Else( () => {

		surfaceColor.assign( vec3( 0.5 ) );

	} );

	/* High-freq detail — expensive, only at close range */

	If( lodMedium.and( uPlanetMode.notEqual( 9 ).or( oceanMask.lessThan( 1.0 ) ) ), () => {

		const hp = sp.mul( 18.0 ).add( vec3( s.mul( 0.73 ) ) );
		const fn1 = gnoised( hp );
		const fine2 = float( 0.0 ).toVar();

		If( lodClose, () => {

			fine2.assign( gnoised( hp.mul( 2.37 ).add( vec3( s.mul( 1.91 ) ) ) ).x );

		} );

		const fineDetail = fn1.x.mul( 0.5 ).add( fine2.mul( 0.25 ) );

		const fineLand = select( uPlanetMode.equal( 9 ), sub( 1.0, oceanMask ), 1.0 );

		If( isFluid, () => {

			surfaceColor.addAssign( uBaseColor2.sub( uBaseColor1 ).mul( fineDetail ).mul( 0.06 ).mul( oceanMask ) );

		} ).Else( () => {

			surfaceColor.mulAssign( add( 1.0, fineDetail.mul( 0.12 ).mul( fineLand ) ) );

		} );

		detailDerivs.addAssign( fn1.yzw.mul( fineLand.mul( 0.3 ) ) );

	} );

	const N = normalize( vRotNormal );
	const V = normalize( cameraPosition.sub( positionWorld ) );

	/* Analytical sphere tangent — continuous at poles, no binary switch seam */

	const T = vec3( N.z.negate().toVar(), 0.0, N.x ).toVar();
	const tLen = length( T );
	T.assign( select( tLen.greaterThan( 0.001 ), T.div( tLen ), vec3( 1.0, 0.0, 0.0 ) ) );
	const B = cross( N, T );
	const derivLen = length( detailDerivs );

	/* Bump fades out at far LOD so it matches the flat atlas shading */
	/* Rocky/crystalline/fungal get stronger bump for terrain character */

	const bumpCap = select( uPlanetMode.equal( 0 ).or( uPlanetMode.equal( 6 ) ).or( uPlanetMode.equal( 7 ) ), 1.0, 0.35 );
	const bumpMul = select( uPlanetMode.equal( 0 ).or( uPlanetMode.equal( 6 ) ).or( uPlanetMode.equal( 7 ) ), 0.7, 0.25 );
	const bumpStrength = min( bumpCap, derivLen.mul( bumpMul ) ).mul( sub( 1.0, lod ) ).mul( uFadeIn );
	const perturbedN = normalize( N.sub( bumpStrength.mul( detailDerivs.x.mul( T ).add( detailDerivs.y.mul( B ) ) ) ) );
	const L = normalize( uLightDir );

	/* Per-subtype roughness — masks modulate base uRoughness per-fragment */

	const effectiveRoughness = uRoughness.toVar();

	/* Rocky biome-driven roughness overrides base when set */

	If( biomeRoughness.greaterThanEqual( 0.0 ), () => {

		effectiveRoughness.assign( biomeRoughness );

	} );

	If( uPlanetMode.equal( 0 ).or( uPlanetMode.equal( 3 ) ).or( uPlanetMode.equal( 9 ) ), () => {

		effectiveRoughness.assign( mix( effectiveRoughness, 0.04, oceanMask ) );

	} );

	If( uPlanetMode.equal( 4 ), () => {

		effectiveRoughness.assign( mix( uRoughness, 0.9, iceCrackMask ) );

	} );

	If( uPlanetMode.equal( 5 ), () => {

		effectiveRoughness.assign( mix( uRoughness, 0.04, volcanicCrackMask.mul( 0.5 ) ) );

	} );

	If( uPlanetMode.equal( 6 ), () => {

		effectiveRoughness.assign( mix( uRoughness, 0.5, crystalEdgeMask ) );

	} );

	If( uPlanetMode.equal( 7 ), () => {

		effectiveRoughness.assign( mix( uRoughness, 0.15, fungalVeinMask.mul( 0.6 ) ) );
		effectiveRoughness.assign( mix( effectiveRoughness, 0.04, oceanMask ) );

	} );

	/* Wrap-light NdotL — softens the terminator, but only where there's air to
	     scatter light past the limb; airless bodies fall back to plain Lambert */

	const atmoF = smoothstep( 0.0, 0.1, uAtmoIntensity );
	const wrap = float( 0.35 ).mul( atmoF );
	const NdotL_raw = dot( perturbedN, L );
	const NdotL = max( 0.0, NdotL_raw.mul( sub( 1.0, wrap ) ).add( wrap ) );
	const H = normalize( L.add( V ) );
	const NdotH = max( 0.0, dot( perturbedN, H ) );
	const NdotV = max( 0.0, dot( perturbedN, V ) );
	const HdotV = max( 0.0, dot( H, V ) );

	/* Cook-Torrance GGX specular */

	const albedo = surfaceColor;
	const F0 = mix( vec3( 0.04 ), albedo, uMetalness );
	const F = fresnelSchlick( HdotV, F0 );
	const D = DistributionGGX( NdotH, effectiveRoughness );
	const G = GeometrySmith( NdotV, NdotL, effectiveRoughness );
	const specular = D.mul( G ).mul( F ).div( max( mul( 4.0, NdotV ).mul( NdotL ), 0.001 ) );

	/* Energy-conserving diffuse — metals have no diffuse.
	     Skip /PI normalization: we have one directional light, no environment
	     map, so the PI divisor just makes everything too dark. */

	const kD = vec3( 1.0 ).sub( F ).mul( sub( 1.0, uMetalness ) );

	/* Snapshot: albedo aliases surfaceColor, which the next line overwrites with the lit result */

	const unlitAlbedo = surfaceColor.toVar();
	surfaceColor.assign( kD.mul( albedo ).add( specular ).mul( NdotL ) );

	/* Ambient floor — uses albedo so dark side stays readable */

	surfaceColor.addAssign( kD.mul( unlitAlbedo ).mul( 0.12 ) );

	/* Broad lobe: the 0.04-roughness pool glint is subpixel at planet scale */

	If( uPlanetMode.equal( 9 ).and( oceanMask.greaterThan( 0.0 ) ), () => {

		const sheen = DistributionGGX( NdotH, float( 0.22 ) ).mul( G ).mul( F ).div( max( mul( 4.0, NdotV ).mul( NdotL ), 0.001 ) ).mul( 0.3 );
		const skyGlance = pow( sub( 1.0, NdotV ), 4.0 ).mul( smoothstep( - 0.1, 0.35, NdotL_raw ) ).mul( atmoF ).mul( 0.3 );
		surfaceColor.addAssign( sheen.mul( NdotL ).add( uAtmoTint.mul( skyGlance ) ).mul( oceanMask ) );

	} );

	/* Crystalline — boosted ambient (gems scatter light internally) + edge glow */

	If( uPlanetMode.equal( 6 ), () => {

		surfaceColor.addAssign( albedo.mul( 0.15 ) );
		surfaceColor.addAssign( uSubsurfaceColor.mul( crystalGlowMask ).mul( uEmissiveIntensity ).mul( 0.5 ) );

	} );

	/* Volcanic emissive — additive glow unaffected by lighting */

	If( uPlanetMode.equal( 5 ), () => {

		/* Soft night dim so the fissure glow doesn't flatten the terminator — lava stays
		   visible on the dark side, just dimmer */

		const nightDim = mix( 0.35, 1.0, smoothstep( - 0.2, 0.4, NdotL_raw ) );
		const lavaGlow = uEmissiveColor.mul( volcanicCrackMask ).mul( uEmissiveIntensity ).mul( 0.6 ).mul( nightDim );
		surfaceColor.addAssign( lavaGlow );

	} );

	If( uPlanetMode.equal( 7 ), () => {

		surfaceColor.addAssign( uEmissiveColor.mul( fungalVeinMask ).mul( uEmissiveIntensity ).mul( 0.4 ) );
		surfaceColor.addAssign( uEmissiveColor.mul( 1.8 ).mul( fungalGlowMask ).mul( uEmissiveIntensity ) );

	} );

	/* Crossfade is handled by the IGN discard at the top of main — kept pixels
	   render opaque so depth writes stay valid during the transition */
	const alpha = float( 1.0 ).toVar();

	If( uOpacity.greaterThanEqual( 0.0 ), () => {

		alpha.mulAssign( uOpacity );

	} ).ElseIf( uPlanetMode.equal( 6 ), () => {

		const bodyTransp = fract( s.mul( 0.137 ) ).toVar();
		bodyTransp.mulAssign( bodyTransp );
		alpha.mulAssign( mix( sub( 1.0, bodyTransp.mul( 0.03 ) ), sub( 1.0, bodyTransp.mul( 0.10 ) ), crystalEdgeMask ) );

	} );

	return vec4( surfaceColor, alpha );

} );