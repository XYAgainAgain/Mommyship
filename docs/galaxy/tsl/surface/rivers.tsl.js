import { abs, clamp, dot, float, Fn, If, max, min, mix, smoothstep, step, sub, uint, vec3 } from 'three/tsl';

import { MAP_SIZE } from '../../rivers.js';
import { slopeNoise } from './rocky-shape.tsl.js';

/* rivers.js's octahedral square, whose border texels sit on the edge */
const riverUv = /*@__PURE__*/ Fn( ( [ sp ] ) => {

	const p = sp.div( dot( abs( sp ), vec3( 1.0 ) ) ).toVar();
	const folded = p.xz.add( step( 0.0, p.xz ).mul( 2.0 ).sub( 1.0 ).mul( max( 0.0, p.y.negate() ) ) );

	return folded.mul( 0.5 - 0.5 / MAP_SIZE ).add( 0.5 );

}, { sp: 'vec3', return: 'vec2' } );

/* bank is radians to the nearest shore, negative in water; water and plain (wet lowland) are 0–1 */
function riversAt( map, sp, salt, footprint ) {

	/* An explicit level: Firefox rejects implicit derivatives after the dither's discard */

	const river = map.sample( riverUv( sp ) ).level( 0 ).toVar();
	const half = river.y, plain = river.z, ragged = float( 0.0 ).toVar();

	If( river.x.lessThan( 0.01 ), () => {

		[ [ 110, 0.8 ], [ 290, 0.5 ], [ 760, 0.3 ] ].forEach( ( [ freq, share ], k ) => {

			const near = sub( 1.0, smoothstep( 0.15, 0.5, footprint.mul( freq ) ) );
			ragged.addAssign( slopeNoise( sp.mul( freq ), salt.add( uint( 20 + k ) ) ).x.mul( near ).mul( share ) );

		} );

	} );

	const bank = river.x.add( ragged.mul( min( half.mul( 0.7 ), 0.004 ) ) ).toVar();

	/* Sub-pixel rivers tint by coverage, and the thinnest fade out */

	const seen = max( half, footprint.mul( 0.5 ) ).toVar();
	const kept = max( smoothstep( 0.4, 1.6, half.div( seen ).mul( 2.0 ) ), smoothstep( 0.004, 0.01, half ) ).mul( smoothstep( 0.0004, 0.0014, half ) );
	const brook = mix( 0.25, 1.0, smoothstep( 0.0015, 0.006, half.add( ragged.mul( 0.001 ) ) ) );
	const water = clamp( seen.sub( half ).sub( bank ).div( max( footprint, 1e-5 ) ).add( 0.5 ), 0.0, 1.0 ).mul( half.div( seen ) ).mul( kept ).mul( brook ).toVar();

	If( plain.greaterThan( 0.55 ).and( footprint.lessThan( 0.006 ) ), () => {

		const pond = slopeNoise( sp.mul( 75.0 ), salt.add( uint( 23 ) ) ).x.add( slopeNoise( sp.mul( 190.0 ), salt.add( uint( 24 ) ) ).x.mul( 0.5 ) );
		const rim = sub( 0.62, plain.mul( 0.34 ) );
		water.assign( max( water, smoothstep( rim, rim.add( footprint.mul( 40.0 ) ).add( 0.02 ), pond ).mul( sub( 1.0, smoothstep( 0.003, 0.006, footprint ) ) ) ) );

	} );

	return { water, bank, half, plain, ragged, valley: river.w };

}

/* Cuts valleys into shape, rockyShape's result, in place */
export function addRivers( map, shape, sp, salt, sea, dry, footprint ) {

	const r = riversAt( map, sp, salt, footprint );

	shape.x.assign( mix( shape.x, min( shape.x, shape.x.sub( sea ).mul( 0.5 ).add( sea ) ), r.valley ) );
	shape.yzw.mulAssign( sub( 1.0, r.valley.mul( 0.85 ) ) );

	const broad = smoothstep( 0.002, 0.008, r.half ).toVar();

	return {
		water: r.water,
		marsh: r.plain.mul( sub( 1.0, smoothstep( 0.35, 0.6, shape.x.sub( sea ) ) ) ),
		shallow: broad.mul( smoothstep( clamp( r.half.mul( 0.25 ), 1e-4, 0.0025 ).negate(), 0.0, r.bank ) ),
		shoal: mix( r.bank.negate().sub( 0.018 ).mul( 0.6 ).clamp( 0.0, 0.03 ).add( 0.03 ), r.bank.mul( - 8.0 ).clamp( 0.02, 0.14 ), dry ),
		bar: broad.mul( sub( 1.0, smoothstep( 0.001, 0.005, r.bank ) ) ).mul( smoothstep( - 0.05, 0.15, r.ragged ) ).mul( smoothstep( 0.6, 0.9, r.plain ) )
	};

}
