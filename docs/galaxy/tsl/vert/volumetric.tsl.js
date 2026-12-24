import { attribute, cameraPosition, cameraWorldMatrix, cos, Fn, float, length, normalize, positionGeometry, select, sin, smoothstep, uniform, varying, vec3 } from 'three/tsl';

const vRayOrigin = varying( vec3(), 'vRayOrigin' );
const vRayDir = varying( vec3(), 'vRayDir' );

export const uRotationTime = uniform( float( 0 ) );
/* 1 raymarches at any distance */
export const uCinema = uniform( float( 0 ) );

/* World units; both the raymarch and the quads draw between the two */
const LOD_FULL = 400;
const LOD_QUAD = 800;

/* aOrbit: radius, angle at the rotation-time base, height, rad/s */
const aOrbit = attribute( 'aOrbit', 'vec4' );
const aScale = attribute( 'aColor', 'vec4' ).w;

const angle = aOrbit.y.add( aOrbit.w.mul( uRotationTime ) );
const center = vec3( aOrbit.x.mul( cos( angle ) ), aOrbit.z, aOrbit.x.mul( sin( angle ) ) ).toVar();
const distance = length( cameraPosition.sub( center ) ).mul( uCinema.oneMinus() ).toVar();
const quadShare = smoothstep( LOD_FULL, LOD_QUAD, distance );

export const vVolumeOpacity = varying( quadShare.oneMinus() );
export const vQuadOpacity = varying( quadShare.mul( 0.6 ) );
export const vCameraDist = varying( distance );

/* The ray is in the sphere's local space; out of range, the sphere collapses to a point */
export const volumeVert = ( ySquash ) => Fn( () => {

	const size = vec3( 1, ySquash, 1 ).mul( aScale );
	const localCam = cameraPosition.sub( center ).div( size ).toVar();
	vRayOrigin.assign( localCam );
	vRayDir.assign( normalize( positionGeometry.sub( localCam ) ) );

	return center.add( select( distance.lessThan( LOD_QUAD ), positionGeometry.mul( size ), vec3( 0 ) ) );

} )();

export const quadVert = /*@__PURE__*/ Fn( () => {

	const corner = cameraWorldMatrix.element( 0 ).xyz.mul( positionGeometry.x ).add( cameraWorldMatrix.element( 1 ).xyz.mul( positionGeometry.y ) );

	return center.add( select( distance.greaterThan( LOD_FULL ), corner.mul( aScale ), vec3( 0 ) ) );

} );
