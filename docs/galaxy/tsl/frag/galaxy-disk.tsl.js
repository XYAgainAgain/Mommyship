import { Discard, Fn, If, length, smoothstep, uv, varyingProperty, vec2, vec4 } from 'three/tsl';

const vColor      = varyingProperty( 'vec3',  'vColor' );
const vBrightness = varyingProperty( 'float', 'vBrightness' );

export const main = /*@__PURE__*/ Fn( () => {

	const dist = length( uv().sub( vec2( 0.5 ) ) );

	If( dist.greaterThan( 0.5 ), () => { Discard(); } );

	const core = smoothstep( 0.3, 0.05, dist );
	const glow = smoothstep( 0.5, 0.15, dist ).mul( 0.2 );
	const alpha = core.add( glow ).mul( vBrightness );
	return vec4( vColor, alpha );

} );
