import { add, cross, float, Fn, fract, mat3, max, min, mul, normalize, normalLocal, positionLocal, uint, varying, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import { gnoise } from '../glsl/noise-common.tsl.js';
import { craterShape, lumps, oddShape } from '../surface/craters.tsl.js';
import { rockyShape } from '../surface/rocky-shape.tsl.js';

const vLocalPos = varying( vec3(), 'vLocalPos' );
const vNormal = varying( vec3(), 'vNormal' );
const vViewDir = varying( vec3(), 'vViewDir' );
const vUv = varying( vec2(), 'vUv' );
/* TSL's normalWorld ignores uRotation */
const vRotNormal = varying( vec3(), 'vRotNormal' );

const VOLCANIC_MODE = 5;

export const uTime = uniform( float( 0 ) );

export const createPlanetDetailVert = ( mode ) => Fn( ( [ uSeed, uDisplacementAmp, uLumpiness, uRotation, uFadeIn, uWobble ] ) => {

	const n = normalize( normalLocal );
	vUv.assign( uv() );
	const s = fract( uSeed.mul( 0.00000013 ) ).mul( 100.0 );
	const objNormal = normalize( positionLocal );

	const np = objNormal.mul( 3.5 );
	const disp = gnoise( np.add( vec3( s, s.mul( 1.37 ), s.mul( 0.71 ) ) ) ).toVar();
	disp.addAssign( mul( 0.4, gnoise( np.mul( 2.3 ).add( vec3( s.mul( 2.31 ), s.mul( 0.53 ), s.mul( 1.91 ) ) ) ) ) );
	disp.mulAssign( uDisplacementAmp );
	const lump = gnoise( objNormal.mul( 1.2 ).add( vec3( s.mul( 0.43 ), s.mul( 0.91 ), s.mul( 0.17 ) ) ) ).toVar();
	lump.addAssign( mul( 0.5, gnoise( objNormal.mul( 2.5 ).add( vec3( s.mul( 1.63 ), s.mul( 0.29 ), s.mul( 1.07 ) ) ) ) ) );
	disp.addAssign( lump.mul( uLumpiness ) );
	/* Grows in with the crossfade, or the silhouette pops from a sphere to a lump */
	const displaced = positionLocal.add( n.mul( disp.mul( uFadeIn ) ) ).toVar();

	vLocalPos.assign( displaced );

	if ( mode === VOLCANIC_MODE ) {

		/* After vLocalPos, or the crust pattern swims with the swells */
		const wp = objNormal.mul( 1.69 ).add( vec3( s.mul( 1.13 ), s.mul( 0.37 ), s.mul( 1.79 ) ) );
		const swell = gnoise( wp.add( vec3( uTime.mul( 0.17 ), uTime.mul( 0.11 ), uTime.mul( - 0.13 ) ) ) ).toVar();
		swell.addAssign( mul( 0.45, gnoise( wp.mul( 2.17 ).sub( vec3( uTime.mul( 0.23 ), uTime.mul( - 0.19 ), uTime.mul( 0.29 ) ) ) ) ) );
		displaced.addAssign( n.mul( swell.mul( uWobble ).mul( uFadeIn ) ) );

	}

	const rotDisplaced = uRotation.mul( displaced );
	vRotNormal.assign( uRotation.mul( objNormal ) );

	return rotDisplaced;

} );

/* Raises land by its height above the sea, so the water stays a true sphere */
export const terrainMain = /*@__PURE__*/ Fn( ( [ uSeed, uLand, uRange, uGround, uRotation, uFadeIn ] ) => {

	const sp = normalize( positionLocal );
	const above = ( dir ) => max( 0.0, rockyShape( dir, uint( uSeed ), uLand, uRange ).x.sub( uGround.y ) );

	/* A lone vertex on a summit makes a needle, so none rises far past the ground 5° around it */

	const east = normalize( vec3( sp.z, 0.0, sp.x.negate() ).add( vec3( 1e-4, 0.0, 0.0 ) ) ).mul( 0.09 ).toVar();
	const north = cross( sp, east ).toVar();
	const around = above( normalize( sp.add( east ) ) ).add( above( normalize( sp.sub( east ) ) ) ).add( above( normalize( sp.add( north ) ) ) ).add( above( normalize( sp.sub( north ) ) ) ).div( 4.0 );
	const altitude = min( above( sp ), around.mul( 1.3 ).add( 0.03 ) );
	const displaced = positionLocal.mul( altitude.mul( uGround.x ).mul( uFadeIn ).add( 1.0 ) );
	vLocalPos.assign( displaced );
	vRotNormal.assign( uRotation.mul( sp ) );

	return uRotation.mul( displaced );

} );

/* Only craters a few mesh cells wide move vertices; shading draws the rest */
export const craterVert = /*@__PURE__*/ Fn( ( [ uSeed, uLand, uRange, uGround, uRotation, uFadeIn ] ) => {

	const sp = normalize( positionLocal );
	const salt = uint( uSeed ).toVar();
	const rounded = craterShape( sp, salt, uLand, uRange, uGround.y, float( 0.03 ) ).height.mul( uGround.x ).add( lumps( sp, salt, uRange.z ).x ).toVar();
	const height = rounded.add( rounded.add( 1.0 ).mul( oddShape( sp, salt, uRange.w ).x ) );
	const displaced = positionLocal.mul( height.mul( uFadeIn ).add( 1.0 ) );
	vLocalPos.assign( displaced );
	vRotNormal.assign( uRotation.mul( sp ) );

	return uRotation.mul( displaced );

} );
