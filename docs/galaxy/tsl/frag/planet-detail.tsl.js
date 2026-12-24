import { abs, acos, add, atan, Break, cameraPosition, clamp, Continue, cos, cross, Discard, div, dot, exp, float, floor, Fn, fract, fwidth, If, int, length, log, Loop, mat3, max, min, mix, mod, mul, normalize, positionWorld, pow, round, screenCoordinate, select, sin, smoothstep, sqrt, step, sub, transpose, uint, uniform, varyingProperty, vec2, vec3, vec4 } from 'three/tsl';

const vLocalPos = varyingProperty( 'vec3', 'vLocalPos' );
const vRotNormal = varyingProperty( 'vec3', 'vRotNormal' );

export const uTime = uniform( float( 0 ) );

/* Mirrors MARKER_RADIUS in planet-detail.js */
const SPHERE_RADIUS = 2.5;

import {
	uvToSphere, hash33, gnoised, fbmd, fbmdO, fbm, fbmO, ridgedFbm, terrainHeightMixed, hexColumns,
	gerstnerWave, blackbodyRGB, craterFbm, voronoi3, distMetric3D,
	cellNoise3D, crystals3D
} from '../glsl/noise-common.tsl.js';
import { ridged, rockyShape, slopeNoise, terrainFbm } from '../surface/rocky-shape.tsl.js';
import { craterShape, lumps, oddShape } from '../surface/craters.tsl.js';
import { addRivers } from '../surface/rivers.tsl.js';

export const flowWarp = /*@__PURE__*/ Fn( ( [ p, s, strength ] ) => {

	const n1 = fbm( p.mul( 1.5 ).add( vec3( s.mul( 0.37 ), s.mul( 1.13 ), s.mul( 0.61 ) ) ), 0.3 );
	const n2 = fbm( p.mul( 1.5 ).add( vec3( s.mul( 1.83 ), s.mul( 0.29 ), s.mul( 1.47 ) ) ), 0.3 );
	const alpha = n1.mul( 6.2832 );
	const beta = n2.mul( 3.1416 );
	const offset = vec3( cos( alpha ).mul( cos( beta ) ), sin( beta ), sin( alpha ).mul( cos( beta ) ) );

	return p.add( offset.mul( strength ) );

}, { p: 'vec3', s: 'float', strength: 'float', return: 'vec3' } );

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

export function oceanSurface( sp, s, depth, roughness, uBaseColor1, time, gw = gerstnerField( sp, s, roughness, time ) ) {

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

/* render* outputs must be .toVar()s: a bare expression is emitted at first use, after later reassignments */

function rockyClimate( sp, salt, lat, uTemperature ) {

	const wiggle = ( freq ) => slopeNoise( sp.mul( freq ).add( vec3( 0.43 ) ), salt.add( uint( 6 ) ) ).x;
	const temp = cos( lat.mul( 3.14159265359 ) ).mul( 0.5 ).add( 0.5 ).add( wiggle( 4.0 ).add( wiggle( 11.0 ).mul( 0.5 ) ).mul( 0.15 ) ).add( uTemperature ).sub( 0.5 ).toVar();
	temp.assign( clamp( temp, 0.0, 1.0 ) );

	return temp;

}

/* Ground only: renderTerrain paints the peaks and the snow */

function rockyBiomes( sp, s, salt, uTemperature, uMoistureOffset, uBiomeCount, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uQ, footprint ) {

	const octD = mix( 2.0, 4.0, uQ );
	const octLo = int( round( mix( 2.0, 3.0, uQ ) ) );
	const octHi = int( round( mix( 2.0, 4.0, uQ ) ) );
	const lat = abs( sp.y );

	const temp = rockyClimate( sp, salt, lat, uTemperature );

	const moistureFbm = terrainFbm( sp.mul( 2.5 ).add( vec3( 0.59 ) ), salt.add( uint( 7 ) ) ).mul( 0.5 ).add( 0.5 );
	const hadleyD = abs( lat ).sub( 0.4 );
	const hadley = sub( 1.0, mul( 0.4, exp( mul( - 8.0, hadleyD ).mul( hadleyD ) ) ) );
	const moisture = clamp( moistureFbm.mul( hadley ).add( uMoistureOffset ), 0.0, 1.0 );

	const biomeScale = add( 0.3, uBiomeCount.mul( 0.7 ) );

	/* Ice, tundra, and boreal skip biomeScale, so a cold planet always has them */

	const iceW = smoothstep( 0.08, 0.18, temp ).oneMinus().toVar();

	const tundraW = smoothstep( 0.05, 0.18, temp ).mul( smoothstep( 0.22, 0.35, temp ).oneMinus() ).toVar();

	const borealW = smoothstep( 0.15, 0.30, temp ).mul( smoothstep( 0.30, 0.45, temp ).oneMinus() ).mul( smoothstep( 0.35, 0.55, moisture ) ).toVar();

	const tempForestW = smoothstep( 0.30, 0.45, temp ).mul( smoothstep( 0.50, 0.65, temp ).oneMinus() ).mul( smoothstep( 0.40, 0.60, moisture ) ).mul( biomeScale ).toVar();

	const grassW = smoothstep( 0.18, 0.35, temp ).mul( smoothstep( 0.60, 0.80, temp ).oneMinus() ).mul( sub( 1.0, smoothstep( 0.55, 0.75, moisture ) ) ).mul( biomeScale ).toVar();

	const sandDesertW = smoothstep( 0.50, 0.65, temp ).mul( smoothstep( 0.20, 0.35, moisture ).oneMinus() ).mul( biomeScale ).toVar();

	const rockyDesertW = smoothstep( 0.45, 0.60, temp ).mul( smoothstep( 0.60, 0.75, temp ).oneMinus() ).mul( smoothstep( 0.20, 0.35, moisture ) ).mul( sub( 1.0, smoothstep( 0.40, 0.55, moisture ) ) ).mul( biomeScale ).toVar();

	const tropicalW = smoothstep( 0.60, 0.80, temp ).mul( smoothstep( 0.50, 0.70, moisture ) ).mul( biomeScale ).toVar();

	/* Grassland fills the zones no biome claims */

	grassW.assign( max( grassW, mul( 0.08, biomeScale ) ) );

	const totalW = iceW.add( tundraW ).add( borealW ).add( tempForestW ).add( grassW ).add( sandDesertW ).add( rockyDesertW ).add( tropicalW ).add( 0.001 );
	iceW.divAssign( totalW );
	tundraW.divAssign( totalW );
	borealW.divAssign( totalW );
	tempForestW.divAssign( totalW );
	grassW.divAssign( totalW );
	sandDesertW.divAssign( totalW );
	rockyDesertW.divAssign( totalW );
	tropicalW.divAssign( totalW );

	const col1 = uBaseColor1, col2 = uBaseColor2, col3 = uBaseColor3;
	const colGrey = vec3( dot( col3, vec3( 0.3, 0.5, 0.2 ) ) ).mul( 0.7 ).add( vec3( 0.15 ) );
	const colWarm = col3.mul( vec3( 1.2, 1.0, 0.7 ) ).add( vec3( 0.08, 0.04, 0.0 ) );
	const biomeColor = vec3( 0.0 ).toVar();
	const biomeDerivs = vec3( 0.0 ).toVar();

	If( iceW.greaterThan( 0.01 ), () => {

		const crack = ridgedFbm( sp.mul( 8.0 ).add( vec3( s.mul( 2.3 ) ) ), 3.5, 2.1, octLo );
		const iceHd = fbmdO( sp.mul( 4.0 ).add( vec3( s.mul( 2.3 ) ) ), 0.4, octD );
		const iceBase = mix( vec3( 0.92, 0.94, 0.98 ), uSubsurfaceColor, 0.10 );
		const cracked = smoothstep( 0.5, 0.8, crack );
		const far = smoothstep( 0.005, 0.016, footprint );
		biomeColor.addAssign( iceW.mul( mix( iceBase, uSubsurfaceColor.mul( 0.4 ).add( vec3( 0.15 ) ), mix( cracked, 0.4, far ) ) ) );
		biomeDerivs.addAssign( iceW.mul( iceHd.yzw ).mul( 0.5 ) );

	} );

	If( tundraW.greaterThan( 0.01 ), () => {

		const tunHd = fbmdO( sp.mul( 3.0 ).add( vec3( s.mul( 0.5 ) ) ), 0.3, octD );
		const splotch = smoothstep( 0.15, 0.45, tunHd.x.mul( 0.5 ).add( 0.5 ) );
		const bare = colGrey.mul( 0.8 ).add( vec3( 0.05, 0.03, 0.02 ) );
		const lichen = mix( col2, colGrey, 0.6 ).mul( 0.5 );
		biomeColor.addAssign( tundraW.mul( mix( bare, lichen, splotch ) ) );
		biomeDerivs.addAssign( tundraW.mul( tunHd.yzw ).mul( 0.25 ) );

	} );

	If( borealW.greaterThan( 0.01 ), () => {

		const trees = ridgedFbm( sp.mul( 5.0 ).add( vec3( s.mul( 1.1 ) ) ), 2.5, 2.0, octLo );
		const borHd = fbmdO( sp.mul( 5.0 ).add( vec3( s.mul( 1.1 ) ) ), 0.8, octD );
		const canopy = smoothstep( 0.35, 0.65, trees );
		const dark = col2.mul( 0.20 );
		const clearing = mix( colGrey, col2, 0.25 ).mul( 0.6 );
		biomeColor.addAssign( borealW.mul( mix( clearing, dark, canopy ) ) );
		biomeDerivs.addAssign( borealW.mul( borHd.yzw ).mul( 0.8 ) );

	} );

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

	If( grassW.greaterThan( 0.01 ), () => {

		const grsHd = fbmdO( sp.mul( 2.0 ).add( vec3( s.mul( 0.3 ) ) ), 0.2, octD );
		const roll = grsHd.x.mul( 0.5 ).add( 0.5 );
		const bright = colWarm.mul( 1.1 ).add( col2.mul( 0.3 ) );
		const shadow = mix( colWarm, col2, 0.4 ).mul( 0.7 );
		biomeColor.addAssign( grassW.mul( mix( shadow, bright, roll ) ) );
		biomeDerivs.addAssign( grassW.mul( grsHd.yzw ).mul( 0.15 ) );

	} );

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

	const roughness = iceW.mul( 0.15 ).add( tundraW.mul( 0.75 ) ).add( borealW.mul( 0.65 ) ).add( tempForestW.mul( 0.55 ) ).add( grassW.mul( 0.70 ) ).add( sandDesertW.mul( 0.85 ) ).add( rockyDesertW.mul( 0.90 ) ).add( tropicalW.mul( 0.50 ) ).toVar();

	return { color: biomeColor, derivs: biomeDerivs, roughness };

}

/* far is 0–1; lift, left out by the bake, is the drawn surface's height over the bare sphere, in planet radii */

export function renderTerrain( sp, s, salt, uTemperature, uMoistureOffset, uBiomeCount, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uWarpStrength, uLand, uRange, uGround, uClimate, uRiverMap, uQ, time, footprint, far, lift ) {

	const snowLine = uGround.z, detail = uGround.w, aridity = uClimate.x, waterShade = uClimate.y;
	const shape = rockyShape( sp, salt, uLand, uRange ).toVar();
	const dry = smoothstep( 0.55, 0.75, aridity ).toVar();
	const river = {};
	for ( const part of [ 'water', 'marsh', 'shallow', 'shoal', 'bar' ] ) river[ part ] = float( 0.0 ).toVar();

	If( uClimate.z.greaterThan( 0.0 ), () => {

		const drawn = addRivers( uRiverMap, shape, sp, salt, uGround.y, dry, footprint );
		for ( const part in river ) river[ part ].assign( drawn[ part ] );

	} );

	const depth = uGround.y.sub( shape.x ).toVar();
	const altitude = max( 0.0, depth.negate() ).toVar();
	const settled = sub( 1.0, far.mul( 0.6 ) ).toVar();
	const valley = dot( shape.yzw, sp ).toVar();
	const slope = shape.yzw.sub( sp.mul( valley ) ).toVar();
	const steep = length( slope ).toVar();
	const pitch = steep.div( uLand.y.mul( max( 1.0, uRange.y ) ) ).toVar();

	const shore = max( steep.mul( footprint ), 0.004 );
	const oceanMask = smoothstep( shore.negate(), shore, depth ).toVar();
	/* Coarse facets can lift below-sea ground clear of the water, which isn't ocean */
	if ( lift ) oceanMask.mulAssign( sub( 1.0, smoothstep( 0.003, 0.007, lift.div( max( 1.0, uGround.x.mul( uRange.y ).div( 0.036 ).mul( 2.0 ).sub( 1.0 ) ) ) ) ) );
	const inland = oceanMask.oneMinus().toVar();
	oceanMask.assign( max( oceanMask, river.water ) );
	river.water.mulAssign( inland );
	depth.assign( mix( depth, max( depth, river.shoal ), river.water ) );
	const land = sub( 1.0, oceanMask ).toVar();

	const color = vec3( 0.0 ).toVar();
	const roughness = float( 0.9 ).toVar();
	const grain = vec3( 0.0 ).toVar();
	const ripples = vec3( 0.0 ).toVar();
	const waterMask = oceanMask.toVar();
	const lat = abs( sp.y ).toVar();

	const parch = ( c ) => mix( c, vec3( 1.3, 0.94, 0.6 ).mul( dot( c, vec3( 0.35, 0.5, 0.15 ) ) ), dry.mul( 0.6 ) );
	const sand = parch( uBaseColor3.mul( vec3( 1.2, 1.0, 0.7 ) ).add( vec3( 0.08, 0.04, 0.0 ) ) ).toVar();

	If( land.greaterThan( 0.0 ), () => {

		/* Widens with the pixel's altitude range, or distant snow glitters */

		const line = snowLine.mul( sub( 1.0, lat.mul( lat ).mul( 0.75 ) ) );
		const blur = steep.mul( footprint ).mul( 0.4 );
		const snow = smoothstep( line.sub( blur ), line.add( blur ).add( 0.25 ), altitude.add( valley.mul( 0.45 ) ) ).mul( sub( 1.0, smoothstep( 9.0, 20.0, pitch ).mul( 0.9 ) ) ).toVar();
		const bare = max( smoothstep( 6.0, 13.0, pitch ), smoothstep( 0.6, 0.95, altitude.div( snowLine ) ) ).mul( smoothstep( 0.15, 0.45, altitude ) ).toVar();

		const soil = sub( 1.0, max( snow, bare ) ).toVar();

		const closeUp = sub( 1.0, smoothstep( 0.003, 0.009, footprint ) ).mul( detail ).toVar();
		const crack = float( 0.0 ).toVar();

		If( soil.greaterThan( 0.0 ), () => {

			const biomes = rockyBiomes( sp, s, salt, uTemperature, uMoistureOffset.sub( aridity.mul( 0.6 ) ), uBiomeCount, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uQ, footprint );
			color.assign( mix( parch( biomes.color ), sand, sub( 1.0, smoothstep( 0.0, 0.05, altitude ) ).mul( 0.2 ) ) );
			color.mulAssign( mix( vec3( 1.0 ), vec3( 0.36, 0.6, 0.42 ), river.marsh.mul( sub( 0.8, dry.mul( 0.4 ) ) ) ) );
			color.assign( mix( color, sand, river.bar.mul( 0.7 ) ) );
			roughness.assign( biomes.roughness );
			grain.assign( biomes.derivs.mul( 0.18 ) );

			If( closeUp.greaterThan( 0.0 ), () => {

				const grit = gnoised( sp.mul( 70.0 ).add( vec3( s.mul( 1.4 ) ) ) );
				color.mulAssign( add( 1.0, grit.x.mul( closeUp ).mul( 0.22 ) ) );
				grain.addAssign( grit.yzw.mul( closeUp.mul( 0.05 ) ) );

			} );

			grain.mulAssign( soil );

		} );

		const rocky = closeUp.mul( bare ).mul( sub( 1.0, snow ) ).toVar();

		If( rocky.greaterThan( 0.0 ), () => {

			const fine = ridged( sp.mul( 40.0 ), salt.add( uint( 8 ) ), uLand.x );
			crack.assign( sub( 1.0, fine.x ).mul( closeUp ) );
			grain.addAssign( fine.yzw.mul( rocky.mul( 0.004 * 40.0 ) ) );

		} );

		const grey = vec3( dot( uBaseColor3, vec3( 0.3, 0.5, 0.2 ) ) ).mul( 0.7 ).add( vec3( 0.15 ) );
		const rock = mix( grey.mul( 0.5 ).add( uBaseColor3.mul( 0.1 ) ), vec3( 0.55, 0.52, 0.48 ), smoothstep( 0.2, 0.9, altitude ) );
		color.assign( mix( color, rock.mul( sub( 1.0, crack.mul( 0.2 ) ) ), bare ) );

		If( dry.greaterThan( 0.0 ), () => {

			const wobble = gnoised( sp.mul( 5.0 ).add( vec3( s.mul( 0.9 ) ) ) ).x.mul( 0.06 );
			const bed = altitude.add( wobble ).mul( 42.0 ).toVar();
			const sharp = sub( 1.0, smoothstep( 1.0, 3.0, steep.mul( footprint ).mul( 42.0 ) ) );
			const bands = sin( bed ).mul( 0.6 ).add( sin( bed.mul( 0.37 ) ) ).mul( 0.3 ).mul( sharp ).add( 0.5 );
			const rust = sand.mul( vec3( 0.62, 0.36, 0.26 ) ).add( vec3( 0.06, 0.02, 0.0 ) );
			color.assign( mix( color, mix( rust, sand.mul( 0.95 ), bands ), dry.mul( smoothstep( 2.0, 6.0, pitch ) ).mul( sub( 1.0, snow ) ).mul( 0.85 ) ) );

		} );

		color.assign( mix( color, vec3( 0.92, 0.94, 0.98 ), snow ) );
		color.mulAssign( sub( 1.0, valley.mul( settled ).mul( sub( 0.45, snow.mul( 0.3 ) ) ) ) );
		roughness.assign( mix( roughness, 0.95, max( bare, snow ) ) );
		grain.mulAssign( land );

	} );

	If( oceanMask.greaterThan( 0.0 ), () => {

		const rings = sin( depth.mul( 90.0 ) ).mul( sub( 1.0, smoothstep( 1.0, 3.0, steep.mul( footprint ).mul( 90.0 ) ) ) ).mul( sub( 1.0, smoothstep( 0.0, 0.25, depth ) ) );
		const mottle = gnoised( sp.mul( 9.0 ).add( vec3( s.mul( 1.6 ) ) ) ).x;
		const playa = mix( sand, vec3( 0.86, 0.82, 0.74 ), smoothstep( 0.0, 0.18, depth ).mul( 0.7 ).add( 0.1 ) ).mul( add( 0.92, rings.mul( 0.06 ).add( mottle.mul( 0.1 ) ) ) );

		const chop = uWarpStrength.mul( 0.4 ), waves = vec4( 0.0 ).toVar();
		If( inland.lessThan( 1.0 ), () => { waves.assign( gerstnerField( sp, s, chop, time ) ); } );
		const ocean = oceanSurface( sp, s, max( 0.0, depth ).mul( 1.5 ), chop, uBaseColor1, time, waves );
		const seaIce = smoothstep( 0.3, 0.7, smoothstep( 0.08, 0.18, rockyClimate( sp, salt, lat, uTemperature ) ).oneMinus() ).toVar();

		const region = river.water.greaterThan( 0.0 ).select( slopeNoise( sp.mul( 6.0 ), salt.add( uint( 25 ) ) ).x, 0.0 ).mul( smoothstep( 0.0, 0.12, altitude ) ).toVar();
		const tinted = mix( mix( ocean.color, vec3( 0.26, 0.31, 0.24 ), smoothstep( 0.0, 0.5, region ).mul( 0.45 ) ), ocean.color.mul( vec3( 0.9, 1.06, 0.88 ) ), smoothstep( 0.0, 0.35, region.negate() ) );
		const plume = river.marsh.mul( river.water.oneMinus() ).mul( 0.18 );
		const fresh = mix( mix( tinted, tinted.mul( 1.3 ).add( vec3( 0.03, 0.06, 0.04 ) ), river.shallow.mul( river.water ).mul( 0.4 ) ), vec3( 0.2, 0.21, 0.12 ), plume );
		const water = mix( fresh.mul( waterShade ), playa, dry ).toVar();

		If( seaIce.greaterThan( 0.0 ), () => {

			const iceGrain = gnoised( sp.mul( 20.0 ).add( vec3( s.mul( 3.0 ) ) ) ).x;
			const ice = mix( vec3( 0.90, 0.93, 0.97 ), uSubsurfaceColor, 0.12 ).mul( add( 0.9, iceGrain.mul( 0.1 ) ) );
			water.assign( mix( water, ice, seaIce ) );

		} );

		color.assign( mix( color, water, oceanMask ) );
		waterMask.mulAssign( sub( 1.0, seaIce ).mul( sub( 1.0, dry ) ) );
		ripples.assign( ocean.derivs.mul( waterMask ).mul( sub( 1.0, smoothstep( 0.003, 0.009, footprint ) ) ).mul( 0.1 ) );

	} );

	return { color, relief: slope.mul( land ).mul( settled ), altitude, depth, grain, ripples, oceanMask: waterMask, roughness };

}

/* far is 0–1; sun, left out by the bake, points at the star in the body's frame */

export function renderCraters( sp, salt, uBaseColor1, uBaseColor2, uLand, uRange, uGround, footprint, far, sun ) {

	const relief = uGround.x, detail = uGround.w;
	const lump = lumps( sp, salt, uRange.z ).toVar();
	const odd = oddShape( sp, salt, uRange.w ).toVar();
	const lean = lump.yzw.sub( sp.mul( dot( lump.yzw, sp ) ) ).div( lump.x.add( 1.0 ) );
	const oddLean = odd.yzw.sub( sp.mul( dot( odd.yzw, sp ) ) ).div( odd.x.add( 1.0 ) );
	const normal = normalize( sp.sub( lean ).sub( oddLean ) ).toVar();
	const shape = craterShape( sp, salt, uLand, uRange, uGround.y, footprint, sun && { cracks: uGround.z, sun, normal, relief } );
	const height = shape.height.mul( relief ).toVar();
	const slope = shape.slope.mul( relief ).toVar();
	const steep = length( slope ).toVar();

	const stain = terrainFbm( sp.mul( 2.3 ).add( vec3( 0.31 ) ), salt.add( uint( 33 ) ) ).add( slopeNoise( sp.mul( 21.0 ), salt.add( uint( 34 ) ) ).x.mul( 0.06 ) ).toVar();
	const patches = terrainFbm( sp.mul( 5.1 ).add( vec3( 0.67 ) ), salt.add( uint( 35 ) ) ).toVar();
	/* Never green; blue keeps its color */
	const dust = ( c ) => {

		const grey = dot( c, vec3( 0.3, 0.5, 0.2 ) ).toVar();
		const blue = clamp( c.z.sub( c.x ).mul( 3.0 ), 0.0, 1.0 );
		return mix( vec3( c.x, min( c.y, max( c.x, c.z ).mul( 0.94 ) ), c.z ), vec3( grey ), sub( 0.62, blue.mul( 0.32 ) ) ).mul( sub( 1.7, grey.mul( 0.95 ) ) );

	};
	const color = mix( dust( uBaseColor1 ), dust( uBaseColor2 ), smoothstep( - 0.14, 0.2, stain ).mul( 0.6 ).add( 0.2 ) ).toVar();
	color.mulAssign( sub( 1.15, smoothstep( 0.02, 0.18, patches ).mul( 0.3 ) ) );
	color.mulAssign( mix( 1.0, add( 0.36, stain.mul( 0.25 ) ), shape.lava ) );
	color.mulAssign( sub( 1.0, shape.deep.mul( 0.45 ) ) );

	const pale = clamp( shape.bright.mul( 0.8 ).add( smoothstep( 0.25, 0.8, steep ).mul( 0.25 ) ), 0.0, 1.0 );
	color.assign( mix( color, color.mul( 1.5 ).add( vec3( 0.05 ) ), pale ) );

	const grain = vec3( 0.0 ).toVar();

	for ( const [ freq, bump, tone ] of [[ 70.0, 0.05, 0.14 ], [ 190.0, 0.08, 0.2 ], [ 510.0, 0.12, 0.26 ]] ) {

		/* Grit finer than about 3 px shimmers */

		const near = sub( 1.0, smoothstep( 0.15, 0.35, footprint.mul( freq ) ) ).mul( detail ).toVar();

		If( near.greaterThan( 0.0 ), () => {

			const grit = slopeNoise( sp.mul( freq ), salt.add( uint( freq ) ) ).toVar();
			grain.addAssign( grit.yzw.mul( near.mul( bump ) ) );
			color.mulAssign( add( 1.0, grit.x.mul( near ).mul( tone ) ) );

		} );

	}

	/* The bake has no light, so its cavities are painted in */

	color.mulAssign( sub( 1.0, smoothstep( 0.05, 0.6, steep ).mul( far ).mul( 0.35 ) ) );
	const rounded = height.add( lump.x ).toVar();
	const all = slope.add( lump.yzw ).add( grain ).toVar();
	all.assign( all.add( all.mul( odd.x ) ).add( odd.yzw.mul( rounded.add( 1.0 ) ) ) );

	return { color, height: rounded.add( rounded.add( 1.0 ).mul( odd.x ) ), slope: all.sub( sp.mul( dot( all, sp ) ) ), shadow: shape.shadow };

}

/* vec2( value, d/dx ) */
const evapSmoothstepD = /*@__PURE__*/ Fn( ( [ edge0, edge1, x ] ) => {

	const span = max( edge1.sub( edge0 ), 1e-5 );
	const t = clamp( x.sub( edge0 ).div( span ), 0.0, 1.0 ).toVar();

	return vec2( t.mul( t ).mul( sub( 3.0, t.mul( 2.0 ) ) ), mul( 6.0, t ).mul( sub( 1.0, t ) ).div( span ) );

}, { edge0: 'float', edge1: 'float', x: 'float', return: 'vec2' } );

/* freq is steps per unit of h; vec2( d(terraced)/dh, riser mask 0–1 ) */
const evapTerrace = /*@__PURE__*/ Fn( ( [ h, freq, sharpness ] ) => {

	const w = mix( 0.76, 0.22, sharpness ).toVar();
	const t = clamp( fract( h.mul( freq ) ).div( w ), 0.0, 1.0 ).toVar();
	const stepDeriv = mul( 6.0, t ).mul( sub( 1.0, t ) ).div( w );

	return vec2( mix( 1.0, stepDeriv, sharpness ), mul( 4.0, t ).mul( sub( 1.0, t ) ) );

}, { h: 'float', freq: 'float', sharpness: 'float', return: 'vec2' } );

/* vec4( 0.5·(F2 − F1), gradient in p units pointing away from borders ) */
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

/* rad per unit of the wind stream function */
const YARDANG_FREQ = 120.0;

/* vec4( height 0–1, gradient ) */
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

/* [ shallow, deep, shore edge, salt stain ] */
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

/* footprint is length( fwidth( sp ) ), taken by the caller: WGSL rejects derivatives in per-fragment branches */

export function renderEvaporite( sp, s, uSlopeness, uBaseColor1, uBaseColor2, uOceanLevel, uQ, uTerrainType, footprint ) {

	/* 1 while a pattern of `cycles` per unit spans ≥ 5 px, 0 by 2 px */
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

	/* Fixed octaves, so uQ can't move the landforms */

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

	/* Taken before the fine layers, for the slope shading below */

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

	/* A negative ocean level leaves the brine to the seed; 0 is dry */
	const poolDrop = select( uOceanLevel.lessThan( 0.0 ), sub( 0.185, fract( s.mul( 0.437 ) ).mul( 0.075 ) ), sub( 0.235, uOceanLevel.mul( 0.125 ) ) );
	const poolCoord = chemField.mul( 0.105 ).sub( relElev ).sub( poolDrop ).toVar();
	const poolMask = smoothstep( 0.0, 0.018, poolCoord ).toVar();
	const poolRim = smoothstep( - 0.052, - 0.007, poolCoord ).mul( sub( 1.0, smoothstep( - 0.003, 0.014, poolCoord ) ) ).toVar();
	const poolDepth = clamp( poolCoord.mul( 9.5 ), 0.0, 1.0 ).toVar();
	const land = sub( 1.0, poolMask ).toVar();
	const solidSalt = saltMask.mul( land ).toVar();

	const saltRidge = float( 0.08 ).toVar();
	const saltInterior = float( 0.55 ).toVar();
	const saltDerivs = vec3( 0.0 ).toVar();

	/* Ridges are ~0.12 of a cell wide, so they need finer pixels than the cells do */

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

	/* The only relief the bake and the map-scale atlas show */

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

	const lonP = vec3( sp.x.mul( 3.0 ), sp.y.mul( 0.5 ), sp.z.mul( 3.0 ) );
	const curlN = gnoised( lonP.add( vec3( s.mul( 0.7 ), 0.0, s.mul( 1.1 ) ) ) );
	const curlWarp = curlN.w.mul( sp.x ).sub( curlN.y.mul( sp.z ) );
	const meander1 = fbm( lonP.add( vec3( s, 0.0, s.mul( 0.7 ) ) ), 0.4 );
	const meander2 = fbm( lonP.add( vec3( meander1.mul( 0.5 ).add( s.mul( 2.1 ) ) ) ), 0.35 );
	const warpedLat = lat.add( curlWarp.mul( uWarpStrength ).mul( 0.4 ) ).add( meander2.mul( 2.0 ).sub( 1.0 ).mul( uWarpStrength ).mul( 0.6 ) ).toVar();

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
		const eyeDist = smoothstep( 0.0, R.mul( 0.2 ), rNoisy ).oneMinus();
		stormEyeMask.assign( max( stormEyeMask, eyeDist.mul( influence ) ) );

	} );

	/* kh: Kelvin-Helmholtz billows */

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

		derivs.mulAssign( sub( 1.0, iceOpacity ) );

	} );

	return { color: surfaceColor, derivs, oceanMask: waterMask };

}

export function renderIce( sp, s, uCrackScale, uBaseColor1, uBaseColor2, uBaseColor3, uSlopeness, uSubsurfaceColor, uQ, uTerrainType ) {

	const octLo = int( round( mix( 2.0, 3.0, uQ ) ) );
	const octHi = int( round( mix( 2.0, 4.0, uQ ) ) );
	const off = vec3( s.mul( 0.13 ), s.mul( 0.37 ), s.mul( 0.71 ) );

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

	const hGain = float( 1.0 ).toVar();
	If( uTerrainType.equal( 0 ), () => { hGain.assign( 0.6 ); } ).ElseIf( uTerrainType.equal( 2 ), () => { hGain.assign( 1.35 ); } );
	height.assign( height.sub( 0.5 ).mul( hGain ).add( 0.5 ) );

	const eps = float( 0.015 );
	const hx = ridgedFbm( sp.add( vec3( eps, 0.0, 0.0 ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.0, 2.2, octHi ).mul( 0.35 ).add( fbm( sp.add( vec3( eps, 0.0, 0.0 ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.65 ) );
	const hy = ridgedFbm( sp.add( vec3( 0.0, eps, 0.0 ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.0, 2.2, octHi ).mul( 0.35 ).add( fbm( sp.add( vec3( 0.0, eps, 0.0 ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.65 ) );
	const hz = ridgedFbm( sp.add( vec3( 0.0, 0.0, eps ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.0, 2.2, octHi ).mul( 0.35 ).add( fbm( sp.add( vec3( 0.0, 0.0, eps ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.65 ) );

	/* The offsets need the center's hGain transform, or the difference skews by a constant */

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

/* Ramps on the far side only: an engulfing star hides most of the near side */

export function moltenGlow( color, hot, facing, fade ) {

	const heat = smoothstep( - 0.97, - 0.45, facing ).mul( fade );

	return mix( color.mul( heat.mul( 0.2 ).add( 1.0 ) ), hot, heat.mul( 0.69 ) );

}

/* Returns final light, not albedo; base colors 1–3 are crust, sinking melt, and rising melt, with emissive between */

function renderMolten( sp, s, uCrackScale, uCraterDensity, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uEmissiveColor, uEmissiveIntensity, uQ, time ) {

	const oct = mix( 2.0, 4.0, uQ );
	const t = time.mul( uTemperature ).mul( 0.06 ).toVar();
	const p = sp.mul( uCrackScale ).add( vec3( s.mul( 0.17 ), s.mul( 0.41 ), s.mul( 0.63 ) ) ).toVar();

	const eddies = gnoised( p.mul( 0.7 ).add( vec3( t, 0.0, t.mul( - 0.6 ) ) ) ).yzw.add( gnoised( p.mul( 1.4 ).add( vec3( t.mul( - 0.8 ), t.mul( 0.7 ), 17.3 ) ) ).yzw.mul( 0.5 ) );
	const q = p.add( cross( sp, eddies ).mul( 0.27 ) ).toVar();

	const melt = fbmO( q.add( vec3( 0.0, t.mul( 0.4 ), 0.0 ) ), 0.8, oct );
	const folds = abs( gnoised( q.mul( 2.1 ).add( vec3( s.mul( 0.9 ), 0.0, t.mul( 0.5 ) ) ) ).x );
	const heat = smoothstep( - 0.3, 0.26, melt ).sub( sub( 1.0, smoothstep( 0.0, 0.2, folds ) ).mul( 0.25 ) );
	const glow = mix( uBaseColor2, uEmissiveColor, smoothstep( 0.0, 0.5, heat ) ).toVar();
	glow.assign( mix( glow, uBaseColor3, smoothstep( 0.5, 1.0, heat ) ) );

	const crust = fbmO( q.mul( 1.6 ).add( vec3( t.mul( - 0.3 ), 31.7, s.mul( 0.53 ) ) ), 0.8, oct ).sub( mix( 0.4, 0.0, uCraterDensity ) ).toVar();
	const island = smoothstep( 0.0, 0.07, crust );
	const seam = smoothstep( - 0.1, 0.0, crust ).mul( sub( 1.0, smoothstep( 0.0, 0.04, crust ) ) );
	const splits = sub( 1.0, smoothstep( 0.0, 0.1, abs( gnoised( q.mul( 4.3 ).add( vec3( s ) ) ).x ) ) );
	const rind = mix( uBaseColor1, uBaseColor2, splits.mul( 0.6 ) );
	const color = mix( mix( glow, rind, island ), uBaseColor3, seam.mul( 0.7 ) ).mul( uEmissiveIntensity );

	return { color, derivs: vec3( 0.0 ), volcanicCrackMask: sub( 1.0, island ) };

}

export function renderVolcanic( sp, s, uCrackScale, uCraterDensity, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uSlopeness, uEmissiveColor, uEmissiveIntensity, uQ, uTerrainType, uCrackPattern, time ) {

	const color = vec3( 0.0 ).toVar();
	const derivs = vec3( 0.0 ).toVar();
	const volcanicCrackMask = float( 0.0 ).toVar();
	const take = ( r ) => {

		color.assign( r.color );
		derivs.assign( r.derivs );
		volcanicCrackMask.assign( r.volcanicCrackMask );

	};

	If( uCrackPattern.equal( 3 ), () => {

		take( renderMolten( sp, s, uCrackScale, uCraterDensity, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uEmissiveColor, uEmissiveIntensity, uQ, time ) );

	} ).Else( () => {

		take( renderFissured( sp, s, uCrackScale, uCraterDensity, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uSlopeness, uEmissiveColor, uEmissiveIntensity, uQ, uTerrainType, uCrackPattern, time ) );

	} );

	return { color, derivs, volcanicCrackMask };

}

function renderFissured( sp, s, uCrackScale, uCraterDensity, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uSlopeness, uEmissiveColor, uEmissiveIntensity, uQ, uTerrainType, uCrackPattern, time ) {

	const octLo = int( round( mix( 2.0, 3.0, uQ ) ) );
	const octHi = int( round( mix( 2.0, 4.0, uQ ) ) );
	const off = vec3( s.mul( 0.17 ), s.mul( 0.41 ), s.mul( 0.63 ) );

	const churnT = time.mul( 0.15 );
	const churnOff = vec3( fbm( sp.mul( 1.5 ).add( vec3( churnT, 0.0, s ) ), 0.3 ).mul( 0.12 ), 0.0, fbm( sp.mul( 1.5 ).add( vec3( s, churnT.mul( 0.7 ), 0.0 ) ), 0.3 ).mul( 0.12 ) );

	const freqBig = uCrackScale.mul( add( 1.4, fract( s.mul( 0.29 ) ).mul( 0.8 ) ) );
	const freqMed = uCrackScale.mul( add( 3.0, fract( s.mul( 0.53 ) ).mul( 2.5 ) ) );
	const freqFine = uCrackScale.mul( add( 7.0, fract( s.mul( 0.71 ) ).mul( 5.0 ) ) );
	const lacBig = add( 1.9, fract( s.mul( 0.41 ) ).mul( 0.6 ) );
	const crackAngle = fract( s.mul( 0.61 ) ).mul( 6.2832 );
	const crackDir = vec3( cos( crackAngle ), 0.0, sin( crackAngle ) );
	const sheared = sp.add( crackDir.mul( dot( sp, crackDir ) ).mul( 0.6 ) );

	const bigFissures = float( 0.0 ).toVar();
	const medFissures = float( 0.0 ).toVar();
	const fineFissures = float( 0.0 ).toVar();

	If( uCrackPattern.equal( 1 ), () => {

		bigFissures.assign( hexColumns( sheared.add( off ).add( churnOff ), freqBig, s ) );
		medFissures.assign( hexColumns( sheared.add( off.mul( 1.5 ) ).add( churnOff ), freqMed, s.add( 3.0 ) ) );
		fineFissures.assign( hexColumns( sheared.add( off.mul( 2.1 ) ), freqFine, s.add( 7.0 ) ) );

	} ).ElseIf( uCrackPattern.equal( 2 ), () => {

		/* Metric 0 or 3, since 1 and 2 look like a square grid; a runtime int, since Naga rejects abstract compares */

		const plateMetric = int( round( fract( s.mul( 0.47 ) ) ) ).mul( int( 3 ) ).toVar();
		const rotA = fract( s.mul( 0.37 ) ).mul( 6.2832 );
		const rotB = fract( s.mul( 0.19 ) ).mul( 6.2832 );
		const cA = cos( rotA );
		const sA = sin( rotA );
		const cB = cos( rotB );
		const sB = sin( rotB );
		const rY = vec3( sheared.x.mul( cA ).add( sheared.z.mul( sA ) ), sheared.y, sheared.z.mul( cA ).sub( sheared.x.mul( sA ) ) );
		const plateP = vec3( rY.x, rY.y.mul( cB ).add( rY.z.mul( sB ) ), rY.z.mul( cB ).sub( rY.y.mul( sB ) ) );
		const plate = crystals3D( plateP.mul( freqBig ).add( off ), 0.85, plateMetric, s ).element( 0 );
		const plateEdge = sub( 1.0, clamp( plate.z.mul( 4.0 ), 0.0, 1.0 ) );
		bigFissures.assign( plateEdge );
		medFissures.assign( plateEdge.mul( 0.85 ) );
		fineFissures.assign( plateEdge.mul( 0.7 ) );

	} ).Else( () => {

		bigFissures.assign( ridgedFbm( sheared.add( off ).add( churnOff ), freqBig, lacBig, octLo ) );
		medFissures.assign( ridgedFbm( sheared.add( off.mul( 1.5 ) ).add( churnOff ), freqMed, 2.3, octHi ) );
		fineFissures.assign( ridgedFbm( sheared.add( off.mul( 2.1 ) ), freqFine, 2.0, octLo ) );

	} );

	const height = ridgedFbm( sp.mul( 2.5 ).add( off.mul( 0.5 ) ), 3.5, 2.2, octHi ).mul( 0.55 ).add( fbm( sp.mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.45 ) ).toVar();

	const hGain = float( 1.0 ).toVar();
	If( uTerrainType.equal( 0 ), () => { hGain.assign( 0.6 ); } ).ElseIf( uTerrainType.equal( 2 ), () => { hGain.assign( 1.35 ); } );
	height.assign( height.sub( 0.5 ).mul( hGain ).add( 0.5 ) );

	const calderaThresh = add( 0.45, fract( s.mul( 0.83 ) ).mul( 0.2 ) );
	const caldera = smoothstep( calderaThresh, calderaThresh.add( 0.3 ), height ).mul( add( 0.15, fract( s.mul( 0.19 ) ).mul( 0.2 ) ) );
	const threshVar = fbm( sp.mul( 2.0 ).add( vec3( s.mul( 0.7 ) ) ), 0.3 ).mul( 0.06 );
	const cracks = smoothstep( add( 0.68, threshVar ), 0.88, bigFissures ).mul( 0.55 ).add( smoothstep( 0.71, 0.89, medFissures ).mul( 0.30 ) ).add( smoothstep( 0.75, 0.90, fineFissures ).mul( 0.15 ) ).add( caldera ).toVar();
	cracks.assign( clamp( cracks, 0.0, 1.0 ) );

	/* Crater-free, since craterFbm is too slow for the finite difference below (375 iterations per axis) */
	const bumpHeight = height.toVar();

	If( uCraterDensity.notEqual( 0.0 ), () => {

		const craters = craterFbm( sp.mul( 1.2 ).add( off.mul( 0.3 ) ) );
		const craterBlend = uCraterDensity.mul( 0.3 );
		height.assign( mix( height, craters, craterBlend ) );

	} );

	const eps = float( 0.015 );
	const hx = ridgedFbm( sp.add( vec3( eps, 0.0, 0.0 ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.5, 2.2, octHi ).mul( 0.55 ).add( fbm( sp.add( vec3( eps, 0.0, 0.0 ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.45 ) );
	const hy = ridgedFbm( sp.add( vec3( 0.0, eps, 0.0 ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.5, 2.2, octHi ).mul( 0.55 ).add( fbm( sp.add( vec3( 0.0, eps, 0.0 ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.45 ) );
	const hz = ridgedFbm( sp.add( vec3( 0.0, 0.0, eps ) ).mul( 2.5 ).add( off.mul( 0.5 ) ), 3.5, 2.2, octHi ).mul( 0.55 ).add( fbm( sp.add( vec3( 0.0, 0.0, eps ) ).mul( 1.5 ).add( vec3( s.mul( 2.0 ) ) ), 0.3 ).mul( 0.45 ) );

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

	const primary = crystals3D( p, 0.85, uCrystalMetric, s ).toVar();
	const cr = primary.element( 0 );
	const crystalVal = cr.x;
	const cellId = cr.y;
	const edgeDist = cr.z;

	const cr2 = crystals3D( p.mul( 2.3 ).add( vec3( s.mul( 0.7 ) ) ), 0.85, uCrystalMetric, s.add( 11.0 ) ).element( 0 ).toVar();

	const cellHue = fract( sin( cellId.mul( 127.1 ) ).mul( 43758.5453 ) );
	const cellColor = mix( uBaseColor1, uBaseColor2, smoothstep( 0.28, 0.38, cellHue ) ).toVar();
	cellColor.assign( mix( cellColor, uBaseColor3, smoothstep( 0.62, 0.72, cellHue ) ) );
	const cellBright = fract( sin( cellId.mul( 43.7 ) ).mul( 12345.6789 ) );
	cellColor.mulAssign( add( 0.82, cellBright.mul( 0.36 ) ) );

	const bandNoise = fbm( sp.mul( 3.0 ).add( vec3( s ) ), 0.2 ).mul( 0.15 );
	const bandPattern = fract( crystalVal.mul( 6.0 ).add( cr2.x.mul( 3.0 ) ).add( bandNoise ) );
	const band = smoothstep( 0.0, 0.3, bandPattern ).mul( smoothstep( 0.5, 1.0, bandPattern ).oneMinus() );
	const bandBright = mix( 0.85, 1.15, band );

	const radialGrad = smoothstep( 0.0, 0.5, crystalVal );
	const coreDark = mix( bandBright, bandBright.mul( 0.78 ), radialGrad.mul( step( uBulbosity, 0.5 ) ) );
	const coreLight = mix( bandBright.mul( 0.78 ), bandBright, radialGrad.mul( step( 0.5, uBulbosity ) ) );
	const brightness = mix( coreDark, coreLight, step( 0.5, uBulbosity ) );
	cellColor.mulAssign( brightness );

	const primaryEdge = smoothstep( 0.0, 0.04, edgeDist );
	const secondaryEdge = smoothstep( 0.0, 0.06, cr2.z );
	const combinedEdge = primaryEdge.mul( mix( 1.0, secondaryEdge, 0.4 ) );

	const edgeColor = mix( cellColor.mul( 0.35 ), uSubsurfaceColor.mul( 0.4 ), 0.5 );
	const surfaceColor = mix( edgeColor, cellColor, combinedEdge ).toVar();
	const glowMask = sub( 1.0, primaryEdge ).add( sub( 1.0, secondaryEdge ).mul( 0.3 ) ).toVar();
	glowMask.assign( clamp( glowMask, 0.0, 1.0 ) );
	const crystalEdgeMask = sub( 1.0, combinedEdge ).toVar();
	const crystalGlowMask = glowMask.toVar();

	const interior = crystalVal.mul( 0.5 ).add( cr2.x.mul( 0.3 ) );
	surfaceColor.mulAssign( add( 0.92, interior.mul( 0.2 ) ) );

	/* Lit as if each cell point is a peak; past a uCrackScale of 6, smaller crystals lean less, or the world looks pebbled */
	const derivs = primary.element( 1 ).mul( min( 2.5, div( 15.0, uCrackScale ) ) );

	return { color: surfaceColor, derivs, crystalEdgeMask, crystalGlowMask };

}

export function renderFungal( sp, s, uWarpStrength, uSlopeness, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uCrackScale, uQ, time ) {

	const octD = mix( 2.0, 4.0, uQ );

	/* After ProceduralPlanet, by colordodge */

	const wp1 = flowWarp( sp.mul( 2.5 ), s, uWarpStrength );
	const wp2 = flowWarp( sp.mul( 1.8 ), s.add( 7.31 ), uWarpStrength.mul( 0.7 ) );
	const hd1 = fbmdO( wp1.add( vec3( s.mul( 0.31 ) ) ), uSlopeness, octD );
	const terrain1 = clamp( hd1.x.mul( 0.5 ).add( 0.5 ).sub( 0.5 ).mul( 2.0 ).add( 0.5 ), 0.0, 1.0 );
	const terrain2 = fbm( wp2.add( vec3( s.mul( 1.73 ) ) ), 0.3 ).mul( 0.5 ).add( 0.5 );
	const derivs = hd1.yzw.toVar();
	const height = terrain1.mul( 0.65 ).add( terrain2.mul( 0.35 ) );

	const color4 = uBaseColor1.add( uBaseColor3 ).mul( 0.5 ).toVar();
	color4.assign( vec3( 1.0 ).sub( color4 ) );
	color4.assign( mix( color4, uBaseColor2, 0.3 ) );
	const surfaceColor = mix( uBaseColor1, uBaseColor2, smoothstep( 0.15, 0.50, terrain1 ) ).toVar();
	surfaceColor.assign( mix( surfaceColor, uBaseColor3, smoothstep( 0.45, 0.80, terrain2 ) ) );
	const crossNoise = terrain1.mul( 0.6 ).add( terrain2.mul( 0.4 ) );
	surfaceColor.assign( mix( surfaceColor, color4, smoothstep( 0.55, 0.85, crossNoise ).mul( 0.45 ) ) );
	surfaceColor.mulAssign( add( 0.75, height.mul( 0.35 ) ) );

	const poolDepth = max( 0.0, sub( 0.45, height ) );
	const poolMask = smoothstep( 0.0, 0.12, poolDepth );

	If( poolMask.greaterThan( 0.01 ), () => {

		const poolColor = uSubsurfaceColor.mul( 0.6 ).add( uBaseColor1.mul( 0.2 ) );
		surfaceColor.assign( mix( surfaceColor, poolColor, poolMask.mul( 0.7 ) ) );

	} );

	const oceanMask = poolMask.toVar();

	const veinOff = vec3( s.mul( 0.17 ), s.mul( 0.41 ), s.mul( 0.63 ) );
	const churnT = time.mul( 0.04 );
	const animOff = vec3( fbm( sp.mul( 0.8 ).add( vec3( churnT, 0.0, s ) ), 0.3 ).mul( 0.06 ), 0.0, fbm( sp.mul( 0.8 ).add( vec3( s, churnT.mul( 0.6 ), 0.0 ) ), 0.3 ).mul( 0.06 ) );

	const veinWarpN1 = fbm( sp.mul( uCrackScale ).mul( 0.7 ).add( vec3( s.mul( 0.9 ) ) ), 0.3 );
	const veinWarpN2 = fbm( sp.mul( uCrackScale ).mul( 0.7 ).add( vec3( s.mul( 1.6 ) ) ), 0.3 );
	const veinWarped = sp.mul( uCrackScale ).add( vec3( veinWarpN1, 0.0, veinWarpN2 ).mul( 0.4 ) ).add( animOff );
	const primaryVeins = ridgedFbm( veinWarped.add( veinOff ), 2.5, 2.1, int( round( mix( 2.0, 3.0, uQ ) ) ) );
	const secondaryVeins = ridgedFbm( sp.mul( uCrackScale ).mul( 2.3 ).add( veinOff.mul( 1.7 ) ).add( animOff ), 1.8, 2.3, int( round( mix( 2.0, 4.0, uQ ) ) ) );
	const threshVar = fbm( sp.mul( 1.5 ).add( vec3( s ) ), 0.3 ).mul( 0.06 );
	const veins = smoothstep( add( 0.75, threshVar ), 0.92, primaryVeins ).mul( 0.6 ).add( smoothstep( 0.78, 0.93, secondaryVeins ).mul( 0.3 ) ).toVar();
	veins.assign( clamp( veins, 0.0, 1.0 ) );

	const pulseFreq = add( 8.0, fract( s.mul( 0.37 ) ).mul( 12.0 ) );
	const pulseSpeed = add( 0.8, fract( s.mul( 0.71 ) ).mul( 1.2 ) );
	const pulse = sin( primaryVeins.mul( pulseFreq ).sub( time.mul( pulseSpeed ) ) ).mul( 0.5 ).add( 0.5 ).toVar();
	pulse.assign( smoothstep( 0.4, 0.9, pulse ).mul( veins ) );
	const fungalVeinMask = veins.toVar();
	const fungalGlowMask = pulse.toVar();

	surfaceColor.assign( mix( surfaceColor, uSubsurfaceColor.mul( 0.15 ), veins.mul( 0.5 ) ) );

	const slope = length( derivs );
	surfaceColor.mulAssign( mix( 1.0, 0.6, smoothstep( 0.15, 1.0, slope.mul( uSlopeness ) ) ) );

	return { color: surfaceColor, derivs, oceanMask, fungalVeinMask, fungalGlowMask };

}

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

/* One shader per mode: a single shader with them all takes several times longer to compile */
export const createPlanetDetailFrag = ( mode ) => Fn( ( [
	uSeed, uSlopeness, uOceanLevel, uTemperature, uCraterDensity, uSpecular,
	uBaseColor1, uBaseColor2, uBaseColor3, uAtmoIntensity, uAtmoTint,
	uBandCount, uWarpStrength, uStormSize,
	uCrackScale, uSubsurfaceColor, uEmissiveIntensity, uEmissiveColor, uBulbosity,
	uRoughness, uMetalness, uCrystalMetric, uMoistureOffset, uBiomeCount,
	uRotation, uLightDir, uLodDist, uFadeIn, uOpacity,
	uCloudCover, uCloudColor, uStorminess, uQuality, uTerrainType, uCrackPattern,
	uLand, uRange, uGround, uClimate, uRiverMap
] ) => {

	/* Before the discard, which breaks the uniformity Firefox requires for WGSL derivatives */

	const footprint = length( fwidth( normalize( vLocalPos ) ) ).toVar();

	/* Interleaved gradient noise (Jimenez 2014); both planet atlas shaders discard the complement */
	const ign = fract( float( 52.9829189 ).mul(
		fract( float( 0.06711056 ).mul( screenCoordinate.x )
			.add( float( 0.00583715 ).mul( screenCoordinate.y ) ) ) ) );
	If( ign.greaterThanEqual( uFadeIn ), () => { Discard(); } );

	const rotated = normalize( vLocalPos );
	const s = fract( uSeed.mul( 0.00000013 ) ).mul( 100.0 );

	/* 0 closest, 1 farthest */

	const lod = smoothstep( 6.0, 16.0, uLodDist );
	const lodClose = lod.lessThan( 0.5 );
	const lodMedium = lod.lessThan( 0.75 );

	const sp = rotated.toVar();
	const isFluid = mode === 2 || mode === 3;

	if ( isFluid ) If( lodMedium, () => {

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

	/* −1 leaves uRoughness in charge */

	const biomeRoughness = float( - 1.0 ).toVar();
	const surfaceColor = vec3( 0.0 ).toVar();
	let moltenColor;
	let relief = null;
	let glint = null;
	let shadow = null;

	if ( mode === 1 ) {

		const r = renderCraters( sp, uint( uSeed ), uBaseColor1, uBaseColor2, uLand, uRange, uGround, footprint, float( 0.0 ), transpose( uRotation ).mul( normalize( uLightDir ) ).toVar() );
		surfaceColor.assign( r.color );
		relief = r.slope.mul( uFadeIn ).div( max( 0.2, r.height.mul( uFadeIn ).add( 1.0 ) ) ).toVar();
		shadow = r.shadow.mul( uFadeIn ).toVar();

	} else if ( mode === 2 ) {

		const r = renderGas( sp, s, uWarpStrength, uStormSize, uBandCount, uBaseColor1, uBaseColor2, uBaseColor3, uQuality );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );

	} else if ( mode === 3 ) {

		const r = renderOcean( sp, s, uSlopeness, uOceanLevel, uWarpStrength, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uQuality, uTime );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		oceanMask.assign( r.oceanMask );

	} else if ( mode === 4 ) {

		const r = renderIce( sp, s, uCrackScale, uBaseColor1, uBaseColor2, uBaseColor3, uSlopeness, uSubsurfaceColor, uQuality, uTerrainType );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		iceCrackMask.assign( r.iceCrackMask );

	} else if ( mode === 5 ) {

		const r = renderVolcanic( sp, s, uCrackScale, uCraterDensity, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uSlopeness, uEmissiveColor, uEmissiveIntensity, uQuality, uTerrainType, uCrackPattern, uTime );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		volcanicCrackMask.assign( r.volcanicCrackMask );
		moltenColor = r.color;

	} else if ( mode === 6 ) {

		const r = renderCrystalline( sp, s, uCrackScale, uCrystalMetric, uBaseColor1, uBaseColor2, uBaseColor3, uBulbosity, uSubsurfaceColor, uQuality );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		crystalEdgeMask.assign( r.crystalEdgeMask );
		crystalGlowMask.assign( r.crystalGlowMask );

	} else if ( mode === 7 ) {

		const r = renderFungal( sp, s, uWarpStrength, uSlopeness, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uCrackScale, uQuality, uTime );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		oceanMask.assign( r.oceanMask );
		fungalVeinMask.assign( r.fungalVeinMask );
		fungalGlowMask.assign( r.fungalGlowMask );

	} else if ( mode === 8 ) {

		const r = renderTerrain( sp, s, uint( uSeed ), uTemperature, uMoistureOffset, uBiomeCount, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uWarpStrength, uLand, uRange, uGround, uClimate, uRiverMap, uQuality, uTime, footprint, smoothstep( 3.0, 12.0, uLodDist ), length( vLocalPos ).div( SPHERE_RADIUS ).sub( 1.0 ) );
		surfaceColor.assign( r.color );
		const rise = uGround.x.mul( uFadeIn );
		relief = r.relief.mul( rise.div( r.altitude.mul( rise ).add( 1.0 ) ) ).add( r.grain.add( r.ripples ).mul( sub( 1.0, lod ).mul( uFadeIn ) ) ).toVar();
		oceanMask.assign( r.oceanMask );
		biomeRoughness.assign( r.roughness );

		/* Shallow water is a lake or a bay, too small for a full sun glint */

		glint = mix( 1.0, smoothstep( 0.0, 0.3, r.depth ).mul( 0.8 ), r.oceanMask ).toVar();

	} else if ( mode === 9 ) {

		const r = renderEvaporite( sp, s, uSlopeness, uBaseColor1, uBaseColor2, uOceanLevel, uQuality, uTerrainType, footprint );
		surfaceColor.assign( r.color );
		detailDerivs.assign( r.derivs );
		oceanMask.assign( r.oceanMask );

	} else {

		surfaceColor.assign( vec3( 0.5 ) );

	}

	if ( ! relief ) If( mode === 9 ? lodMedium.and( oceanMask.lessThan( 1.0 ) ) : lodMedium, () => {

		const hp = sp.mul( 18.0 ).add( vec3( s.mul( 0.73 ) ) );
		const fn1 = gnoised( hp );
		const fine2 = float( 0.0 ).toVar();

		If( lodClose, () => {

			fine2.assign( gnoised( hp.mul( 2.37 ).add( vec3( s.mul( 1.91 ) ) ) ).x );

		} );

		const fineDetail = fn1.x.mul( 0.5 ).add( fine2.mul( 0.25 ) );

		const fineLand = mode === 9 ? sub( 1.0, oceanMask ) : float( 1.0 );

		if ( isFluid ) {

			surfaceColor.addAssign( uBaseColor2.sub( uBaseColor1 ).mul( fineDetail ).mul( 0.06 ).mul( oceanMask ) );

		} else {

			surfaceColor.mulAssign( add( 1.0, fineDetail.mul( 0.12 ).mul( fineLand ) ) );

		}

		detailDerivs.addAssign( fn1.yzw.mul( fineLand.mul( 0.3 ) ) );

	} );

	const N = normalize( vRotNormal );
	const V = normalize( cameraPosition.sub( positionWorld ) );

	const T = vec3( N.z.negate().toVar(), 0.0, N.x ).toVar();
	const tLen = length( T );
	T.assign( select( tLen.greaterThan( 0.001 ), T.div( tLen ), vec3( 1.0, 0.0, 0.0 ) ) );
	const B = cross( N, T );
	const derivLen = length( detailDerivs );

	/* Fades with distance to match the flat atlas shading */

	const strongBump = mode === 6 || mode === 7;
	const bumpCap = float( strongBump ? 1.0 : 0.35 );
	const bumpMul = float( strongBump ? 0.7 : 0.25 );
	const bumpStrength = min( bumpCap, derivLen.mul( bumpMul ) ).mul( sub( 1.0, lod ) ).mul( uFadeIn );
	let perturbedN;

	if ( relief ) {

		perturbedN = normalize( uRotation.mul( sp.sub( relief ).add( sp.mul( dot( relief, sp ) ) ) ) );

	} else if ( mode === 6 ) {

		const lean = detailDerivs.sub( sp.mul( dot( detailDerivs, sp ) ) );
		perturbedN = normalize( N.sub( uRotation.mul( lean ).mul( bumpStrength ) ) );

	} else {

		perturbedN = normalize( N.sub( bumpStrength.mul( detailDerivs.x.mul( T ).add( detailDerivs.y.mul( B ) ) ) ) );

	}

	const L = normalize( uLightDir );

	const effectiveRoughness = uRoughness.toVar();

	If( biomeRoughness.greaterThanEqual( 0.0 ), () => {

		effectiveRoughness.assign( biomeRoughness );

	} );

	if ( mode === 3 || mode === 9 ) {

		effectiveRoughness.assign( mix( effectiveRoughness, 0.04, oceanMask ) );

	}

	if ( mode === 8 ) {

		effectiveRoughness.assign( mix( effectiveRoughness, 0.22, oceanMask ) );

	}

	if ( mode === 4 ) {

		effectiveRoughness.assign( mix( uRoughness, 0.9, iceCrackMask ) );

	}

	if ( mode === 5 ) {

		effectiveRoughness.assign( mix( uRoughness, 0.04, volcanicCrackMask.mul( 0.5 ) ) );

	}

	if ( mode === 6 ) {

		effectiveRoughness.assign( mix( uRoughness, 0.5, crystalEdgeMask ) );

	}

	if ( mode === 7 ) {

		effectiveRoughness.assign( mix( uRoughness, 0.15, fungalVeinMask.mul( 0.6 ) ) );
		effectiveRoughness.assign( mix( effectiveRoughness, 0.04, oceanMask ) );

	}

	/* Only air scatters light past the terminator, so airless bodies stay plain Lambert */

	const atmoF = smoothstep( 0.0, 0.1, uAtmoIntensity );
	const wrap = float( mode === 8 ? 0.25 : 0.35 ).mul( atmoF );
	const NdotL_raw = dot( perturbedN, L );
	const NdotL = max( 0.0, NdotL_raw.mul( sub( 1.0, wrap ) ).add( wrap ) ).toVar();
	if ( shadow ) NdotL.mulAssign( shadow.oneMinus() );

	/* Mode 8's glint needs the sun up, so no wrap; the nudge keeps H finite when L and V are opposed */

	const NdotSun = mode === 8 ? max( 0.0, NdotL_raw ) : NdotL;
	const H = normalize( mode === 8 ? L.add( V ).add( perturbedN.mul( 1e-3 ) ) : L.add( V ) );
	const NdotH = max( 0.0, dot( perturbedN, H ) );
	const NdotV = max( 0.0, dot( perturbedN, V ) );
	const HdotV = max( 0.0, dot( H, V ) );

	const albedo = surfaceColor;
	const F0 = mix( vec3( 0.04 ), albedo, uMetalness );
	const F = fresnelSchlick( HdotV, F0 );
	const D = DistributionGGX( NdotH, effectiveRoughness );
	const G = GeometrySmith( NdotV, NdotSun, effectiveRoughness );
	let specular = D.mul( G ).mul( F ).div( max( mul( 4.0, NdotV ).mul( NdotSun ), 0.001 ) );

	/* Steep relief near the limb can face away from the camera */

	if ( mode === 8 ) specular = specular.mul( step( 1e-4, NdotV ).mul( glint ) );

	/* No /π: with one directional light and no environment map, it only darkens everything */

	const kD = vec3( 1.0 ).sub( F ).mul( sub( 1.0, uMetalness ) );

	/* albedo aliases surfaceColor, which the next line overwrites */

	const unlitAlbedo = surfaceColor.toVar();
	surfaceColor.assign( mode === 8 ? kD.mul( albedo ).mul( NdotL ).add( specular.mul( NdotSun ) ) : kD.mul( albedo ).add( specular ).mul( NdotL ) );

	surfaceColor.addAssign( kD.mul( unlitAlbedo ).mul( 0.12 ) );

	/* Broad lobe: the 0.04-roughness pool glint is subpixel at planet scale */

	if ( mode === 9 ) If( oceanMask.greaterThan( 0.0 ), () => {

		const sheen = DistributionGGX( NdotH, float( 0.22 ) ).mul( G ).mul( F ).div( max( mul( 4.0, NdotV ).mul( NdotL ), 0.001 ) ).mul( 0.3 );
		const skyGlance = pow( max( 0.0, sub( 1.0, NdotV ) ), 4.0 ).mul( smoothstep( - 0.1, 0.35, NdotL_raw ) ).mul( atmoF ).mul( 0.3 );
		surfaceColor.addAssign( sheen.mul( NdotL ).add( uAtmoTint.mul( skyGlance ) ).mul( oceanMask ) );

	} );

	if ( mode === 8 ) {

		const edge = max( 0.0, sub( 1.0, NdotV ) );
		surfaceColor.addAssign( uAtmoTint.mul( edge.mul( edge ).mul( edge ).mul( 0.5 ).add( 0.04 ) ).mul( smoothstep( - 0.1, 0.35, NdotL_raw ) ).mul( atmoF ).mul( oceanMask ) );

	}

	if ( mode === 6 ) {

		surfaceColor.addAssign( albedo.mul( 0.15 ) );
		surfaceColor.addAssign( uSubsurfaceColor.mul( crystalGlowMask ).mul( uEmissiveIntensity ).mul( 0.5 ) );

	}

	if ( mode === 5 ) {

		const nightDim = mix( 0.35, 1.0, smoothstep( - 0.2, 0.4, NdotL_raw ) );
		const lavaGlow = uEmissiveColor.mul( volcanicCrackMask ).mul( uEmissiveIntensity ).mul( 0.6 ).mul( nightDim );
		surfaceColor.addAssign( lavaGlow );

		If( uCrackPattern.equal( 3 ), () => {

			const rim = pow( max( 0.0, sub( 1.0, max( 0.0, dot( N, V ) ) ) ), 2.0 ).mul( 0.9 ).mul( uFadeIn );
			const hot = uBaseColor3.mul( uEmissiveIntensity );
			surfaceColor.assign( moltenGlow( mix( moltenColor, mix( uEmissiveColor.mul( uEmissiveIntensity ), hot, 0.6 ), rim ), hot, dot( N, L ), uFadeIn ) );

		} );

	}

	if ( mode === 7 ) {

		surfaceColor.addAssign( uEmissiveColor.mul( fungalVeinMask ).mul( uEmissiveIntensity ).mul( 0.4 ) );
		surfaceColor.addAssign( uEmissiveColor.mul( 1.8 ).mul( fungalGlowMask ).mul( uEmissiveIntensity ) );

	}

	/* The discard above does the crossfade, so kept pixels stay opaque and their depth is valid */
	const alpha = float( 1.0 ).toVar();

	const fixedAlpha = If( uOpacity.greaterThanEqual( 0.0 ), () => {

		alpha.mulAssign( uOpacity );

	} );

	if ( mode === 6 ) fixedAlpha.Else( () => {

		const bodyTransp = fract( s.mul( 0.137 ) ).toVar();
		bodyTransp.mulAssign( bodyTransp );
		alpha.mulAssign( mix( sub( 1.0, bodyTransp.mul( 0.03 ) ), sub( 1.0, bodyTransp.mul( 0.10 ) ), crystalEdgeMask ) );

	} );

	return vec4( surfaceColor, alpha );

} );