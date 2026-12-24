import { cos, Discard, Fn, If, dot, float, fract, fwidth, int, ivec2, length, max, mix, normalize, round, screenCoordinate, select, sin, smoothstep, texture, uniform, varyingProperty, vec2, vec3, vec4 } from 'three/tsl';

import { uvToSphere } from '../glsl/noise-common.tsl.js';
import { uAtlas } from './planet-atlas.tsl.js';
import {
	renderGas, renderOcean,
	renderIce, renderVolcanic, renderCrystalline, renderFungal, renderEvaporite, moltenGlow, uTime,
} from './planet-detail.tsl.js';

const vUv = varyingProperty( 'vec2', 'vUv' );
const vLayer = varyingProperty( 'float', 'vLayer' );
const vCrossfade = varyingProperty( 'float', 'vCrossfade' );
const vInstanceColor = varyingProperty( 'vec3', 'vInstanceColor' );
const vDetailFade = varyingProperty( 'float', 'vDetailFade' );
const vLightDir = varyingProperty( 'vec3', 'vLightDir' );
const vSphereNormal = varyingProperty( 'vec3', 'vSphereNormal' );

/* No sampler: float32 is unfilterable on WebGPU, and Firefox rejects the binding (Chromium allows it) */
export const uParamTex = texture( null ).setSampler( false );
/* 0 (fewest octaves) to 1 (matches the detail mesh) */
export const uQuality = uniform( float( 0 ) );

const TEXEL = 1 / 256; // planet-bake.js's ATLAS_SIZE

export const main = /*@__PURE__*/ Fn( () => {

	/* Before the discard, as in planet-detail.tsl.js */

	const footprint = length( fwidth( uvToSphere( vUv ) ) ).toVar();

	/* Interleaved gradient noise (Jimenez 2014); planet-detail.tsl.js discards the complement */
	const ign = fract( float( 52.9829189 ).mul(
		fract( float( 0.06711056 ).mul( screenCoordinate.x )
			.add( float( 0.00583715 ).mul( screenCoordinate.y ) ) ) ) );
	If( ign.lessThan( vDetailFade ), () => { Discard(); } );

	const baked = uAtlas.sample( vUv ).depth( int( vLayer.add( 0.5 ) ) ).rgb;
	const surfaceColor = baked.toVar();
	const selfLit = float( 0.0 ).toVar();
	const facing = dot( normalize( vSphereNormal ), normalize( vLightDir ) ).toVar();
	const wrap = float( 0.0 ).toVar();

	/* Only in the fade band: at map range the raw detail albedo is too dark unlit */
	If( vDetailFade.greaterThan( 0.001 ), () => {
		/* Mirrors buildParamTexture() in planet-bake.js */
		const layerI = int( vLayer.add( 0.5 ) );
		const t0 = uParamTex.sample( ivec2( int( 0 ), layerI ) );
		const t1 = uParamTex.sample( ivec2( int( 1 ), layerI ) );
		const t2 = uParamTex.sample( ivec2( int( 2 ), layerI ) );
		const t3 = uParamTex.sample( ivec2( int( 3 ), layerI ) );
		const t4 = uParamTex.sample( ivec2( int( 4 ), layerI ) );
		const t5 = uParamTex.sample( ivec2( int( 5 ), layerI ) );
		const t6 = uParamTex.sample( ivec2( int( 6 ), layerI ) );
		const t7 = uParamTex.sample( ivec2( int( 7 ), layerI ) );

		const seed = t0.x;
		const mode = int( round( t0.y ) );
		const slopeness = t0.z;
		const oceanLevel = t0.w;
		const temperature = t1.x;
		const craterDensity = t1.y;
		const baseColor1 = t2.xyz;
		const warpStrength = t2.w;
		const baseColor2 = t3.xyz;
		const stormSize = t3.w;
		const baseColor3 = t4.xyz;
		const bandCount = t4.w;
		const subsurfaceColor = t5.xyz;
		const crackScale = t5.w;
		const emissiveColor = t6.xyz;
		const emissiveIntensity = t6.w;
		const bulbosity = t7.x;
		const crystalMetric = int( round( t7.y ) );
		const terrainType = int( round( t7.z ) );
		const crackPattern = int( round( t7.w ) );
		const molten = mode.equal( int( 5 ) ).and( crackPattern.equal( int( 3 ) ) ).toVar();

		const sp = uvToSphere( vUv );
		/* X only, undoing uvToSphere's mirror; planet-bake.tsl.js also flips Y for the layer's row order */
		const unmirrored = sp.mul( vec3( - 1.0, 1.0, 1.0 ) );
		const s = fract( seed.mul( 0.00000013 ) ).mul( 100.0 );
		const live = vec3( 0.5 ).toVar();

		If( mode.equal( int( 1 ) ).or( mode.equal( int( 8 ) ) ), () => {

			/* These keep the bake, since their noise is slow to compile; its alpha is altitude, which relights the slopes */

			live.assign( baked );
			const layer = int( vLayer.add( 0.5 ) );
			const altitude = ( u, v ) => uAtlas.sample( vUv.add( vec2( u, v ) ) ).depth( layer ).level( 0 ).a;
			const phi = vUv.x.mul( 6.28318530718 ).toVar(), theta = vUv.y.oneMinus().mul( 3.14159265359 ).toVar();
			const around = altitude( TEXEL, 0 ).sub( altitude( - TEXEL, 0 ) ).div( max( sin( theta ), 0.05 ).mul( 2 * TEXEL * 6.28318530718 ) );
			const down = altitude( 0, - TEXEL ).sub( altitude( 0, TEXEL ) ).div( 2 * TEXEL * 3.14159265359 );
			const east = vec3( sin( phi ), 0.0, cos( phi ) );
			const south = vec3( cos( phi ).mul( cos( theta ) ).negate(), sin( theta ).negate(), sin( phi ).mul( cos( theta ) ) );
			const relief = east.mul( around ).add( south.mul( down ) ).mul( vDetailFade.mul( 0.4 ) );
			facing.assign( dot( normalize( normalize( vSphereNormal ).sub( relief ) ), normalize( vLightDir ) ) );
			wrap.assign( select( mode.equal( int( 8 ) ), 0.25, 0.0 ) );

		} ).ElseIf( mode.equal( int( 2 ) ), () => {
			live.assign( renderGas( sp, s, warpStrength, stormSize, bandCount, baseColor1, baseColor2, baseColor3, uQuality ).color );
		} ).ElseIf( mode.equal( int( 3 ) ), () => {
			live.assign( renderOcean( sp, s, slopeness, oceanLevel, warpStrength, baseColor1, baseColor2, baseColor3, temperature, uQuality, uTime ).color );
		} ).ElseIf( mode.equal( int( 4 ) ), () => {
			live.assign( renderIce( sp, s, crackScale, baseColor1, baseColor2, baseColor3, slopeness, subsurfaceColor, uQuality, terrainType ).color );
		} ).ElseIf( mode.equal( int( 5 ) ), () => {
			live.assign( renderVolcanic( select( molten, unmirrored, sp ), s, crackScale, craterDensity, baseColor1, baseColor2, baseColor3, temperature, slopeness, emissiveColor, emissiveIntensity, uQuality, terrainType, crackPattern, uTime ).color );
		} ).ElseIf( mode.equal( int( 6 ) ), () => {
			live.assign( renderCrystalline( sp, s, crackScale, crystalMetric, baseColor1, baseColor2, baseColor3, bulbosity, subsurfaceColor, uQuality ).color );
		} ).ElseIf( mode.equal( int( 9 ) ), () => {
			live.assign( renderEvaporite( unmirrored, s, slopeness, baseColor1, baseColor2, oceanLevel, uQuality, terrainType, footprint ).color );
		} ).Else( () => {
			live.assign( renderFungal( sp, s, warpStrength, slopeness, baseColor1, baseColor2, baseColor3, subsurfaceColor, crackScale, uQuality, uTime ).color );
		} );

		surfaceColor.assign( mix( baked, live, smoothstep( 0.0, 0.35, vDetailFade ) ) );
		If( molten, () => {

			selfLit.assign( 1.0 );
			surfaceColor.assign( moltenGlow( surfaceColor, baseColor3.mul( emissiveIntensity ), facing, vDetailFade ) );

		} );
	} );

	/* Unlit at map scale, so dark-side planets never vanish */
	const NdotL = max( 0.0, mix( facing, 1.0, wrap ) );
	const shade = mix( 1.0, max( NdotL.mul( 0.88 ).add( 0.12 ), selfLit ), vDetailFade );

	const color = mix( vInstanceColor, surfaceColor.mul( shade ), vCrossfade );
	return vec4( color, 1.0 );

} );
