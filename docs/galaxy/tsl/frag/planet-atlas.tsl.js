import { Discard, Fn, If, dot, float, fract, int, max, mix, normalize, screenCoordinate, texture, uniform, varyingProperty, vec4 } from 'three/tsl';

const vUv = varyingProperty( 'vec2', 'vUv' );
const vLayer = varyingProperty( 'float', 'vLayer' );
const vCrossfade = varyingProperty( 'float', 'vCrossfade' );
const vInstanceColor = varyingProperty( 'vec3', 'vInstanceColor' );
const vDetailFade = varyingProperty( 'float', 'vDetailFade' );
const vLightDir = varyingProperty( 'vec3', 'vLightDir' );
const vSphereNormal = varyingProperty( 'vec3', 'vSphereNormal' );

export const uAtlas = texture( null );
/* Unused here, though systems.js sets it every frame */
export const uTime = uniform( float( 0 ) );

export const main = /*@__PURE__*/ Fn( () => {

	/* Interleaved gradient noise (Jimenez 2014); planet-detail.tsl.js discards the complement */
	const ign = fract( float( 52.9829189 ).mul(
		fract( float( 0.06711056 ).mul( screenCoordinate.x )
			.add( float( 0.00583715 ).mul( screenCoordinate.y ) ) ) ) );
	If( ign.lessThan( vDetailFade ), () => { Discard(); } );

	/* Rounded: see star-atlas.tsl.js */
	const texColor = uAtlas.sample( vUv ).depth( int( vLayer.add( 0.5 ) ) ).rgb;

	const NdotL = max( 0.0, dot( normalize( vSphereNormal ), normalize( vLightDir ) ) );
	const shade = mix( 1.0, NdotL.mul( 0.88 ).add( 0.12 ), vDetailFade );

	const color = mix( vInstanceColor, texColor.mul( shade ), vCrossfade );
	return vec4( color, 1.0 );

} );
