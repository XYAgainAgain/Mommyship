import { attribute, float, Fn, normalize, positionGeometry, positionLocal, varying, uv, vec2, vec3 } from 'three/tsl';

/* three.js writes the setColorAt color to vInstanceColor before this runs */
const aPackedInfo = attribute( 'aPackedInfo', 'vec4' );
/* In instance-local space */
const aLightDir = attribute( 'aLightDir', 'vec3' );
export const vUv = varying( vec2(), 'vUv' );
export const vLayer = varying( float(), 'vLayer' );
export const vCrossfade = varying( float(), 'vCrossfade' );
export const vDetailFade = varying( float(), 'vDetailFade' );
export const vLightDir = varying( vec3(), 'vLightDir' );
export const vSphereNormal = varying( vec3(), 'vSphereNormal' );

export const main = /*@__PURE__*/ Fn( () => {

	vUv.assign( uv() );
	vLayer.assign( aPackedInfo.x );
	vCrossfade.assign( aPackedInfo.y );
	vDetailFade.assign( aPackedInfo.w );
	vLightDir.assign( aLightDir );
	vSphereNormal.assign( normalize( positionGeometry ) );

	/* Holds the instance transform, so scaling it here moves the planet */

	return positionLocal;

} );
