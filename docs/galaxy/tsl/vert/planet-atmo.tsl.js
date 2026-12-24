import { Fn, normalize, positionLocal, varying, vec3 } from 'three/tsl';

/* In uLightDir's world frame, since the planet group never rotates; TSL's normalWorld reads as garbage here */
const vSphereNormal = varying( vec3(), 'vSphereNormal' );
const vLocalPos = varying( vec3(), 'vLocalPos' );

export const main = /*@__PURE__*/ Fn( ( [ uCloudRotation ] ) => {

	const sphereDir = normalize( positionLocal );
	vSphereNormal.assign( sphereDir );
	vLocalPos.assign( uCloudRotation.mul( sphereDir ) );

	/* Without .xyz, TSL emits an empty builtinClipSpace when a varying also reads positionLocal */
	return positionLocal.xyz;

} );
