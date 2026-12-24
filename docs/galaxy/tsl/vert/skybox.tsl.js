import { varying, vec3, normalize, positionLocal, Fn } from 'three/tsl';

export const vWorldDir = varying( vec3(), 'vWorldDir' );

export const main = /*@__PURE__*/ Fn( () => {

	vWorldDir.assign( normalize( positionLocal ) );

	return positionLocal;

} );
