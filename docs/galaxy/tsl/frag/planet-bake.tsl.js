import { abs, float, Fn, fract, fwidth, If, int, length, max, pow, select, sin, smoothstep, sub, texture, uint, uniform, varyingProperty, vec2, vec3, vec4 } from 'three/tsl';

import { uvToSphere } from '../glsl/noise-common.tsl.js';
import { NO_RIVERS } from '../../terrain.js';
import {
	renderGas, renderOcean,
	renderIce, renderVolcanic, renderCrystalline, renderFungal, renderEvaporite, renderTerrain, renderCraters,
} from './planet-detail.tsl.js';

const vUv = varyingProperty( 'vec2', 'vUv' );

export const uSeed = uniform( float( 0 ) );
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

export const uBandCount = uniform( float( 0 ) );
export const uWarpStrength = uniform( float( 0 ) );
export const uStormSize = uniform( float( 0 ) );

export const uCrackScale = uniform( float( 0 ) );
export const uSubsurfaceColor = uniform( vec3( 0, 0, 0 ) );
export const uEmissiveIntensity = uniform( float( 0 ) );
export const uEmissiveColor = uniform( vec3( 0, 0, 0 ) );
export const uBulbosity = uniform( float( 0 ) );
export const uCrystalMetric = uniform( int( 0 ) );

export const uMoistureOffset = uniform( float( 0 ) );
export const uBiomeCount = uniform( float( 0 ) );

export const uTerrainType = uniform( int( 1 ) );
/* 0 fissures, 1 hex columns, 2 plates, 3 molten */
export const uCrackPattern = uniform( int( 0 ) );

/* Packed by setTerrainUniforms() in terrain.js */

export const uLand = uniform( vec4( 0 ) );
export const uRange = uniform( vec4( 0 ) );
export const uGround = uniform( vec4( 0 ) );
export const uClimate = uniform( vec3( 0 ) );
export const uRiverMap = texture( NO_RIVERS );

/* Uniforms, never literals: Naga rejects abstract-typed math like mix( 2.0, 4.0, q ) */

export const uBakeTime = uniform( float( 0 ) );
export const uBakeQuality = uniform( float( 1 ) );

export const createPlanetBakeFrag = ( mode ) => Fn( () => {

	const sp = uvToSphere( vUv );
	/* The close-up's sphere: uvToSphere mirrors X, and a layer's first row is its top */
	const turned = sp.mul( vec3( - 1.0, - 1.0, 1.0 ) );
	const footprint = length( fwidth( sp ) ).toVar();
	const s = fract( uSeed.mul( 0.00000013 ) ).mul( 100.0 );
	const result = vec4( 0.0 ).toVar();

	/* Alpha is a material mask, or in modes 1 and 8 the altitude in planet radii */

	if ( mode === 1 ) {

		const r = renderCraters( turned, uint( uSeed ), uBaseColor1, uBaseColor2, uLand, uRange, uGround, footprint, float( 1.0 ) );
		result.assign( vec4( r.color, r.height ) );

	} else if ( mode === 2 ) {

		const r = renderGas( sp, s, uWarpStrength, uStormSize, uBandCount, uBaseColor1, uBaseColor2, uBaseColor3, uBakeQuality );
		result.assign( vec4( r.color, 0.0 ) );

	} else if ( mode === 3 ) {

		const r = renderOcean( sp, s, uSlopeness, uOceanLevel, uWarpStrength, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uBakeQuality, uBakeTime );
		const polarSpec = sub( 1.0, smoothstep( 0.0, 0.7, abs( sp.y ) ).mul( 0.5 ) );
		result.assign( vec4( r.color, uSpecular.mul( r.oceanMask ).mul( polarSpec ) ) );

	} else if ( mode === 4 ) {

		const r = renderIce( sp, s, uCrackScale, uBaseColor1, uBaseColor2, uBaseColor3, uSlopeness, uSubsurfaceColor, uBakeQuality, uTerrainType );
		result.assign( vec4( r.color, uSpecular.mul( sub( 1.0, r.iceCrackMask.mul( 0.8 ) ) ) ) );

	} else if ( mode === 5 ) {

		const r = renderVolcanic( select( uCrackPattern.equal( 3 ), turned, sp ), s, uCrackScale, uCraterDensity, uBaseColor1, uBaseColor2, uBaseColor3, uTemperature, uSlopeness, uEmissiveColor, uEmissiveIntensity, uBakeQuality, uTerrainType, uCrackPattern, uBakeTime );
		result.assign( vec4( r.color, r.volcanicCrackMask.mul( uEmissiveIntensity ) ) );

	} else if ( mode === 6 ) {

		const r = renderCrystalline( sp, s, uCrackScale, uCrystalMetric, uBaseColor1, uBaseColor2, uBaseColor3, uBulbosity, uSubsurfaceColor, uBakeQuality );
		const edge = r.crystalEdgeMask;
		result.assign( vec4( r.color, uSpecular.mul( sub( 1.0, edge ) ).add( edge.mul( uEmissiveIntensity ).mul( 0.3 ) ) ) );

	} else if ( mode === 7 ) {

		const r = renderFungal( sp, s, uWarpStrength, uSlopeness, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uCrackScale, uBakeQuality, uBakeTime );
		result.assign( vec4( r.color, r.fungalVeinMask.mul( uEmissiveIntensity ) ) );

	} else if ( mode === 8 ) {

		const r = renderTerrain( turned, s, uint( uSeed ), uTemperature, uMoistureOffset, uBiomeCount, uBaseColor1, uBaseColor2, uBaseColor3, uSubsurfaceColor, uWarpStrength, uLand, uRange, uGround, uClimate, uRiverMap, uBakeQuality, uBakeTime, footprint, float( 1.0 ) );
		result.assign( vec4( r.color, r.altitude.mul( uGround.x ) ) );

	} else if ( mode === 9 ) {

		const r = renderEvaporite( turned, s, uSlopeness, uBaseColor1, uBaseColor2, uOceanLevel, uBakeQuality, uTerrainType, footprint );
		result.assign( vec4( r.color, uSpecular.mul( r.oceanMask ) ) );

	} else {

		result.assign( vec4( vec3( 0.5 ), 0.0 ) );

	}

	const sinPhi = sin( vUv.y.mul( 3.14159265359 ) );
	const rimDist = max( 0.0, sub( 1.0, sinPhi.mul( 1.5 ) ) );
	const rim = pow( rimDist, 3.0 ).mul( uAtmoIntensity ).mul( 0.4 );
	result.rgb.addAssign( uAtmoTint.mul( rim ) );
	return result;

} );
