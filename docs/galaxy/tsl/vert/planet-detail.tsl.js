// Three.js Transpiler r183

import { add, float, Fn, fract, mat3, mul, normalize, normalLocal, positionLocal, varying, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { gnoise } from '../glsl/noise-common.tsl.js';

const vLocalPos = varying( vec3(), 'vLocalPos' );
const vNormal = varying( vec3(), 'vNormal' );
const vViewDir = varying( vec3(), 'vViewDir' );
const vUv = varying( vec2(), 'vUv' );
/* uRotation-aware world normal; TSL's normalWorld ignores our in-shader rotation. */
const vRotNormal = varying( vec3(), 'vRotNormal' );

/* Shared across all detail instances */
export const uTime = uniform( float( 0 ) );

/* Per-instance uniforms accepted as parameters for multi-instance pool rendering */

export const main = /*@__PURE__*/ Fn( ( [ uSeed, uDisplacementAmp, uLumpiness, uRotation, uFadeIn ] ) => {

	const n = normalize( normalLocal );
	vUv.assign( uv() );
	const s = fract( uSeed.mul( 0.00000013 ) ).mul( 100.0 );
	const objNormal = normalize( positionLocal );

	/* All displacement from body-local coords so geometry is static per seed */

	const np = objNormal.mul( 3.5 );
	const disp = gnoise( np.add( vec3( s, s.mul( 1.37 ), s.mul( 0.71 ) ) ) ).toVar();
	disp.addAssign( mul( 0.4, gnoise( np.mul( 2.3 ).add( vec3( s.mul( 2.31 ), s.mul( 0.53 ), s.mul( 1.91 ) ) ) ) ) );
	disp.mulAssign( uDisplacementAmp );
	const lump = gnoise( objNormal.mul( 1.2 ).add( vec3( s.mul( 0.43 ), s.mul( 0.91 ), s.mul( 0.17 ) ) ) ).toVar();
	lump.addAssign( mul( 0.5, gnoise( objNormal.mul( 2.5 ).add( vec3( s.mul( 1.63 ), s.mul( 0.29 ), s.mul( 1.07 ) ) ) ) ) );
	disp.addAssign( lump.mul( uLumpiness ) );
	/* Displacement grows in with the crossfade so the dithered silhouette
	   morphs from the atlas sphere instead of popping to the lumpy shape */
	const displaced = positionLocal.add( n.mul( disp.mul( uFadeIn ) ) );

	/* Fragment gets body-local pos for texture — craters stick to surface */

	vLocalPos.assign( displaced );

	/* Rotate the rigid shape for visual spin */

	const rotDisplaced = uRotation.mul( displaced );
	vRotNormal.assign( uRotation.mul( objNormal ) );

	return rotDisplaced;

} );

// Wire to NodeMaterial:
//   material.positionNode = main();
