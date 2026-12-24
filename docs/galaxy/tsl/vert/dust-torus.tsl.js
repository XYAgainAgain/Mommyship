import { Fn, normalize, positionLocal, varyingProperty } from 'three/tsl';

const vRayOrigin = varyingProperty( 'vec3', 'vRayOrigin' );
const vRayDir = varyingProperty( 'vec3', 'vRayDir' );

/* uLocalCam comes from JS, since modelWorldMatrix breaks three.js's WGSL here */
export const main = /*@__PURE__*/ Fn( ( [ uLocalCam ] ) => {

	vRayOrigin.assign( uLocalCam );
	vRayDir.assign( normalize( positionLocal.sub( uLocalCam ) ) );

	return positionLocal;

} );
