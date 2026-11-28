// Three.js Transpiler r183

import { add, float, Fn, fract, modelWorldMatrix, modelViewMatrix, mul, normalize, normalLocal, positionLocal, varying, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { gnoise } from '../glsl/noise-common.tsl.js';

const vUv = varying( vec2(), 'vUv' );
const vWorldPos = varying( vec3(), 'vWorldPos' );
const vNoise = varying( float(), 'vNoise' );

/* Shared across all pulsar instances */
export const uTime = uniform( float( 0 ) );

/* Per-instance uniforms accepted as parameters */

export const main = /*@__PURE__*/ Fn( ( [ uSeed ] ) => {

	vUv.assign( uv() );
	const s = fract( uSeed.mul( 0.00000013 ) ).mul( 100.0 );
	const np = positionLocal.mul( 0.15 ).add( vec3( s ) );

	/* Mesh warping synced to spin — fast, jittery EM field distortion */

	const wobble = gnoise( np.add( vec3( uTime.mul( 1.2 ), uTime.mul( 0.8 ), uTime.mul( 0.9 ) ) ) ).toVar();
	wobble.addAssign( mul( 0.5, gnoise( np.mul( 2.3 ).add( vec3( uTime.mul( 2.0 ), uTime.mul( - 1.4 ), uTime.mul( 1.6 ) ) ) ) ) );
	wobble.mulAssign( 0.5 );
	vNoise.assign( wobble );
	const n = normalize( normalLocal );
	const displaced = positionLocal.add( n.mul( wobble ) );
	vWorldPos.assign( modelWorldMatrix.mul( vec4( displaced, 1.0 ) ).xyz );

	return displaced;

} );

// Wire to NodeMaterial:
//   material.positionNode = main();
