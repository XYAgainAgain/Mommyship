// Three.js Transpiler r183

import { add, cameraPosition, cos, div, float, Fn, fract, mat3, max, modelWorldMatrix, modelViewMatrix, mul, normalize, normalLocal, modelNormalMatrix, positionLocal, sin, varying, uniform, vec3, vec4 } from 'three/tsl';
import { gnoise } from '../glsl/noise-common.tsl.js';

const vLocalPos = varying( vec3(), 'vLocalPos' );
const vNormal = varying( vec3(), 'vNormal' );
const vViewDir = varying( vec3(), 'vViewDir' );

/* Shared across all detail instances */
export const uTime = uniform( float( 0 ) );

/* Per-instance uniforms accepted as parameters for multi-instance pool rendering */

/* Lightweight noise for vertex displacement — matches fragment shader's hash */

export const main = /*@__PURE__*/ Fn( ( [ uSeed, uGranScale, uSize, uBubbleAmp, uRotation ] ) => {

	const n = normalize( normalLocal );
	vLocalPos.assign( positionLocal );

	/* Vertex displacement — noise in the same domain as the fragment shader */

	const s = fract( uSeed.mul( 0.00000013 ) ).mul( 100.0 );
	const sizeInv = div( 1.0, max( uSize, 0.3 ) );
	const objNormal = normalize( positionLocal );
	const rotated = uRotation.mul( objNormal );
	const np = rotated.mul( uGranScale ).mul( sizeInv );

	/* Two octaves for organic shape — animated with slow time rotation */

	const angle = uTime.mul( 0.008 );
	const sa = sin( angle ), ca = cos( angle );
	const rp = vec3( np.x.mul( ca ).sub( np.z.mul( sa ) ), np.y, np.x.mul( sa ).add( np.z.mul( ca ) ) );
	const disp = gnoise( rp.add( vec3( s, s.mul( 1.37 ), s.mul( 0.71 ) ) ) ).toVar();
	disp.addAssign( mul( 0.45, gnoise( rp.mul( 2.17 ).add( vec3( s.mul( 2.31 ), s.mul( 0.53 ), s.mul( 1.91 ) ) ) ) ) );
	disp.mulAssign( uBubbleAmp );
	const displaced = positionLocal.add( n.mul( disp ) );
	const worldPos = modelWorldMatrix.mul( vec4( displaced, 1.0 ) );
	vNormal.assign( normalize( modelNormalMatrix.mul( n ) ) );
	vViewDir.assign( normalize( cameraPosition.sub( worldPos.xyz ) ) );

	return displaced;

} );

// Wire to NodeMaterial:
//   material.positionNode = main();
