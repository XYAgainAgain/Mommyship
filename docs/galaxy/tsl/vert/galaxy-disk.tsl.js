import { abs, add, attribute, cameraPosition, clamp, cos, cross, div, exp, float, Fn, length, mix, normalize, positionLocal, sin, smoothstep, varyingProperty, uniform, vec3 } from 'three/tsl';

const aOffset     = attribute( 'aOffset',     'vec3' );
const aColor      = attribute( 'color',       'vec3' );
const aSize       = attribute( 'aSize',       'float' );
const aBrightness = attribute( 'aBrightness', 'float' );
const aRadius     = attribute( 'aRadius',     'float' );

/* TSL's vertexColor reads as 0 with InstancedBufferGeometry */
export const vColor      = varyingProperty( 'vec3',  'vColor' );
export const vBrightness = varyingProperty( 'float', 'vBrightness' );

export const uTime = uniform( float( 0 ) );

export const main = /*@__PURE__*/ Fn( () => {

	vColor.assign( aColor );
	vBrightness.assign( aBrightness );

	const coreBoost = exp( aRadius.negate().mul( 0.05 ) ).mul( 0.30 );
	const angularSpeed = add( 0.06, div( 0.008, aRadius.add( 60.0 ) ) ).add( coreBoost );
	const angle = uTime.mul( angularSpeed );
	const cosA = cos( angle );
	const sinA = sin( angle );
	const pos = vec3(
		aOffset.x.mul( cosA ).sub( aOffset.z.mul( sinA ) ),
		aOffset.y,
		aOffset.x.mul( sinA ).add( aOffset.z.mul( cosA ) )
	);

	const toCamVec = cameraPosition.sub( pos );
	const toCamera = normalize( toCamVec );
	const right = normalize( cross( vec3( 0, 1, 0 ), toCamera ) );
	const up = cross( toCamera, right );

	const distToCam = length( toCamVec );
	/* Far stars dim edge-on, where thousands stack into a white bar */
	const tilt = smoothstep( 0.02, 0.35, abs( toCamera.y ) );
	vBrightness.mulAssign( mix( 1.0, mix( 0.33, 1.0, tilt ), smoothstep( 60.0, 250.0, distToCam ) ) );
	/* Constant on screen; the 2.5 cap keeps the far view from washing out to white */
	const screenScale = aSize.mul( distToCam ).mul( 0.004 );
	const scale = clamp( screenScale, aSize.mul( 0.06 ), float( 2.5 ) );

	return pos
		.add( right.mul( positionLocal.x.mul( scale ) ) )
		.add( up.mul( positionLocal.y.mul( scale ) ) );

} );
