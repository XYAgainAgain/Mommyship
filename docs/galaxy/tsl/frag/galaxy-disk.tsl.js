import { Discard, Fn, If, length, smoothstep, uv, varyingProperty, vec2, vec4 } from 'three/tsl';

const vColor      = varyingProperty( 'vec3',  'vColor' );
const vBrightness = varyingProperty( 'float', 'vBrightness' );

/* Mirrored by starShape in map2d.js */
export const main = /*@__PURE__*/ Fn( () => {

	const dist = length( uv().sub( vec2( 0.5 ) ) );

	If( dist.greaterThan( 0.5 ), () => { Discard(); } );

	const core = smoothstep( 0.05, 0.3, dist ).oneMinus();
	const glow = smoothstep( 0.15, 0.5, dist ).oneMinus().mul( 0.2 );
	const alpha = core.add( glow ).mul( vBrightness );
	return vec4( vColor, alpha );

} );
