import { attribute, float, Fn, positionLocal, varying, uv, vec2 } from 'three/tsl';

const aLayer = attribute( 'aLayer', 'float' );
const aCrossfade = attribute( 'aCrossfade', 'float' );
const aDetailFade = attribute( 'aDetailFade', 'float' );
export const vUv = varying( vec2(), 'vUv' );
export const vLayer = varying( float(), 'vLayer' );
export const vCrossfade = varying( float(), 'vCrossfade' );
export const vDetailFade = varying( float(), 'vDetailFade' );

export const main = /*@__PURE__*/ Fn( () => {

	vUv.assign( uv() );
	vLayer.assign( aLayer );
	vCrossfade.assign( aCrossfade );
	vDetailFade.assign( aDetailFade );

	/* Holds the instance transform, so scaling it here moves the star */

	return positionLocal;

} );
