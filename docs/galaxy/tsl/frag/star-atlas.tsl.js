import { Discard, float, Fn, fract, If, int, mix, screenCoordinate, texture, varyingProperty, vec4 } from 'three/tsl';

const vUv = varyingProperty( 'vec2', 'vUv' );
const vLayer = varyingProperty( 'float', 'vLayer' );
const vCrossfade = varyingProperty( 'float', 'vCrossfade' );
const vDetailFade = varyingProperty( 'float', 'vDetailFade' );
const vInstanceColor = varyingProperty( 'vec3', 'vInstanceColor' );

export const uAtlas = texture( null );

export const main = /*@__PURE__*/ Fn( () => {

	/* Interleaved gradient noise (Jimenez 2014); star-detail.tsl.js discards the complement */
	const ign = fract( float( 52.9829189 ).mul(
		fract( float( 0.06711056 ).mul( screenCoordinate.x )
			.add( float( 0.00583715 ).mul( screenCoordinate.y ) ) ) ) );
	If( ign.lessThan( vDetailFade ), () => { Discard(); } );

	/* Round, never truncate: in Firefox, interpolation can turn 17 into 16.9999, which is the wrong layer */
	const texColor = uAtlas.sample( vUv ).depth( int( vLayer.add( 0.5 ) ) ).rgb;
	const color = mix( vInstanceColor, texColor, vCrossfade );
	return vec4( color, 1.0 );

} );
