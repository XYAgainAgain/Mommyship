// Three.js Transpiler r183

import { abs, float, Fn, fract, fwidth, If, int, length, max, pow, select, sin, smoothstep, sub, uniform, varyingProperty, vec3, vec4 } from 'three/tsl';

import { uvToSphere } from '../glsl/noise-common.tsl.js';
import {
	renderRocky, renderBarren, renderGas, renderOcean,
	renderIce, renderVolcanic, renderCrystalline, renderFungal, renderEvaporite,
} from './planet-detail.tsl.js';

const vUv = varyingProperty( 'vec2', 'vUv' );

export const uSeed = uniform( float( 0 ) );
export const uPlanetMode = uniform( int( 0 ) );
export const uSlopeness = uniform( float( 0 ) );
export const uOceanLevel = uniform( float( 0 ) );
export const uTemperature = uniform( float( 0 ) );
export const uCraterDensity = uniform( float( 0 ) );
export const uSpecular = uniform( float( 0 ) );
export const uBaseColor1 = uniform( vec3( 0, 0, 0 ) );
export const uBaseColor2 = uniform( vec3( 0, 0, 0 ) );
export const uBaseColor3 = uniform( vec3( 0, 0, 0 ) );
export const uAtmoIntensity = uniform( float( 0 ) );
export const uAtmoTint = uniform( vec3( 0, 0, 0 ) );

/* Gas */

export const uBandCount = uniform( float( 0 ) );
export const uWarpStrength = uniform( float( 0 ) );
export const uStormSize = uniform( float( 0 ) );

/* Exotic */

export const uCrackScale = uniform( float( 0 ) );
export const uSubsurfaceColor = uniform( vec3( 0, 0, 0 ) );
export const uEmissiveIntensity = uniform( float( 0 ) );
export const uEmissiveColor = uniform( vec3( 0, 0, 0 ) );
export const uBulbosity = uniform( float( 0 ) );
export const uCrystalMetric = uniform( int( 0 ) );

/* Rocky biome system */

export const uMoistureOffset = uniform( float( 0 ) );
export const uBiomeCount = uniform( float( 0 ) );

/* Terrestrial variety — 0 smooth / 1 fractal / 2 ridged; crack family 0 fissure / 1 hex / 2 plate */

export const uTerrainType = uniform( int( 1 ) );
export const uCrackPattern = uniform( int( 0 ) );

/* Uniforms, never literals: Naga rejects abstract-typed runtime math like mix( 2.0, 4.0, q ).
   Quality 1 matches the live atlas where it crossfades from the bake. */

export const uBakeTime = uniform( float( 0 ) );
export const uBakeQuality = uniform( float( 1 ) );

export const main = /*@__PURE__*/ Fn( () => {

	const sp = uvToSphere( vUv );
	const footprint = length( fwidth( sp ) ).toVar();
	const s = fract( uSeed.mul( 0.00000013 ) ).mul( 100.0 );
	const result = vec4( 0.0 ).toVar();

	/* Alpha is the per-subtype material mask (spec, lava, veins, edge glow) */

	If( uPlanetMode.equal( 0 ), () => {

		const r = renderRocky( sp, s, uSlopeness, uTemperature, uMoistureOffset, uBiomeCount, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uOceanLevel, uWarpStrength, uBakeQuality, uTerrainType, uBakeTime );
		result.assign( vec4( r.color, select( r.unicedOceanMask.greaterThan( 0.01 ), uSpecular.mul( r.oceanMask ), 0.0 ) ) );

	} ).ElseIf( uPlanetMode.equal( 1 ), () => {

		const r = renderBarren( sp, s, uSlopeness, uBaseColor1, uBaseColor2, uBakeQuality, uTerrainType );
		result.assign( vec4( r.color, 0.0 ) );

	} ).ElseIf( uPlanetMode.equal( 2 ), () => {

		const r = renderGas( sp, s, uWarpStrength, uStormSize, uBandCount, uBaseColor1, uBaseColor2, uBaseColor3, uBakeQuality );
		result.assign( vec4( r.color, 0.0 ) );

	} ).ElseIf( uPlanetMode.equal( 3 ), () => {

		const r = renderOcean( sp, s, uSlopeness, uOceanLevel, uWarpStrength, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uBakeQuality, uBakeTime );
		const polarSpec = sub( 1.0, smoothstep( 0.0, 0.7, abs( sp.y ) ).mul( 0.5 ) );
		result.assign( vec4( r.color, uSpecular.mul( r.oceanMask ).mul( polarSpec ) ) );

	} ).ElseIf( uPlanetMode.equal( 4 ), () => {

		const r = renderIce( sp, s, uCrackScale, uBaseColor1, uBaseColor2, uBaseColor3, uSlopeness, uSubsurfaceColor, uBakeQuality, uTerrainType );
		result.assign( vec4( r.color, uSpecular.mul( sub( 1.0, r.iceCrackMask.mul( 0.8 ) ) ) ) );

	} ).ElseIf( uPlanetMode.equal( 5 ), () => {

		const r = renderVolcanic( sp, s, uCrackScale, uCraterDensity, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uSlopeness, uEmissiveColor, uEmissiveIntensity, uBakeQuality, uTerrainType, uCrackPattern, uBakeTime );
		result.assign( vec4( r.color, r.volcanicCrackMask.mul( uEmissiveIntensity ) ) );

	} ).ElseIf( uPlanetMode.equal( 6 ), () => {

		const r = renderCrystalline( sp, s, uCrackScale, uCrystalMetric, uBaseColor1, uBaseColor2, uBaseColor3, uBulbosity, uSubsurfaceColor, uBakeQuality );
		const edge = r.crystalEdgeMask;
		result.assign( vec4( r.color, uSpecular.mul( sub( 1.0, edge ) ).add( edge.mul( uEmissiveIntensity ).mul( 0.3 ) ) ) );

	} ).ElseIf( uPlanetMode.equal( 7 ), () => {

		const r = renderFungal( sp, s, uWarpStrength, uSlopeness, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uCrackScale, uBakeQuality, uBakeTime );
		result.assign( vec4( r.color, r.fungalVeinMask.mul( uEmissiveIntensity ) ) );

	} ).ElseIf( uPlanetMode.equal( 9 ), () => {

		/* uvToSphere is X-mirrored against SphereGeometry; the flip matches the detail mesh.
		   Drop it when the global mirror fix lands. */

		const r = renderEvaporite( sp.mul( vec3( - 1.0, 1.0, 1.0 ) ), s, uSlopeness, uBaseColor1, uBaseColor2, uBakeQuality, uTerrainType, footprint );
		result.assign( vec4( r.color, uSpecular.mul( r.oceanMask ) ) );

	} ).Else( () => {

		result.assign( vec4( vec3( 0.5 ), 0.0 ) );

	} );

	/* Bake atmosphere rim hint at UV edges (equirectangular pole = sphere limb) */

	const sinPhi = sin( vUv.y.mul( 3.14159265359 ) );
	const rimDist = max( 0.0, sub( 1.0, sinPhi.mul( 1.5 ) ) );
	const rim = pow( rimDist, 3.0 ).mul( uAtmoIntensity ).mul( 0.4 );
	result.rgb.addAssign( uAtmoTint.mul( rim ) );
	return result;

} );
