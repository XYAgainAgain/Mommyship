import { clamp, cross, dot, float, floor, If, int, length, Loop, max, min, mix, normalize, round, select, smoothstep, sqrt, step, sub, uint, uvec3, vec2, vec3, vec4 } from 'three/tsl';
import { cellVector, lattice, slopeNoise } from './rocky-shape.tsl.js';

const APRON = 0.55; // Ejecta width in rim radii
const LENGTH = 0.61; // Half a scar's length over its reach
const PITCH = 2.4; // Between a chain's bowls, in half-widths; must exceed 2

/* One size of low-angle impacts; writes to craterShape()'s recent, bright, and shadow */
export function addGouges( sp, salt, size, share, age, finest, state, light ) {

	const { recent, bright, shadow } = state;
	const q = sp.div( size ).add( vec3( 0.71, 0.13, 0.37 ) ).toVar();
	const low = floor( q.sub( 0.5 ) ).toVar();

	Loop( { start: int( 0 ), end: int( 8 ), type: 'int', condition: '<', name: 'g' }, ( { g } ) => {

		const at = low.add( vec3( g.bitAnd( int( 1 ) ), g.shiftRight( int( 1 ) ).bitAnd( int( 1 ) ), g.shiftRight( int( 2 ) ) ) ).toVar();
		const spot = lattice( at ).toVar();
		const roll = cellVector( spot, salt.add( uint( 64 ) ) ).mul( 0.5 ).add( 0.5 ).toVar();

		If( roll.x.lessThan( share ), () => {

			const center = sp.add( at.add( 0.5 ).add( cellVector( spot, salt ).mul( 0.5 ) ).sub( q ).mul( size ) ).toVar();
			const far = length( center ).toVar();
			const up = center.div( far ).toVar();
			const e = sp.sub( up ).toVar();
			const ball = size.mul( mix( 0.4, 0.5, roll.z ) ).toVar();
			const sunk = far.sub( 1.0 );
			const reach = sqrt( max( 0.0, ball.mul( ball ).sub( sunk.mul( sunk ) ).div( far ) ) ).toVar();

			If( dot( e, e ).lessThan( reach.mul( reach ) ), () => {

				/* Along and across the impact's path; both are straight in 3D, so their slopes are t and b */

				const turn = cellVector( spot, salt.add( uint( 128 ) ) ).add( vec3( 0.0, 1e-3, 0.0 ) ).toVar();
				const t = normalize( turn.sub( up.mul( dot( turn, up ) ) ) ).toVar();
				const b = cross( up, t ).toVar();
				const kind = roll.x.div( share ).toVar();
				const oval = kind.lessThan( 0.34 ).toVar(), chain = kind.greaterThan( 0.67 ).toVar();
				const long = reach.mul( LENGTH ).toVar();
				const wide = long.div( select( oval, mix( 1.5, 2.6, roll.z ), mix( 3.6, 7.0, roll.z ) ) ).toVar();
				const seen = smoothstep( finest.mul( 1.2 ), finest.mul( 3.5 ), wide ).toVar();

				If( seen.greaterThan( 0.0 ), () => {

					const fresh = roll.y.pow( mix( 0.7, 3.0, age ) ).toVar();
					const freq = float( 1.1 ).div( wide ).toVar();
					const rough = select( oval, float( 0.12 ), float( 0.4 ) ).toVar();
					const n = slopeNoise( sp.mul( freq ), salt ).mul( rough ).toVar();
					const u = dot( e, t ).div( long ).toVar();

					const beat = dot( e, t ).div( wide.mul( PITCH ) ).toVar();
					const sway = beat.mul( 2.3 ).add( roll.y.mul( 6.0 ) ).toVar();
					const warped = beat.add( sway.sin().mul( 0.12 ) ).toVar();
					const nearest = warped.sub( round( warped ) ).mul( PITCH ).toVar();

					/* Levels off past the rim, so neighbors' ejecta meet without a crease */

					const over = max( 0.0, nearest.abs().sub( 1.0 ) ).div( PITCH / 2 - 1 ).toVar();
					const p = select( chain, nearest.sub( nearest.sign().mul( over ).mul( over ).mul( PITCH / 4 - 0.5 ) ), u ).toVar();
					const dp = select( chain, sway.cos().mul( 0.276 ).add( 1.0 ).mul( over.oneMinus() ).div( wide ), float( 1.0 ).div( long ) ).toVar();
					const v = dot( e, b ).div( wide ).add( n.x ).toVar();
					const pulse = beat.mul( 1.7 ).add( roll.z.mul( 40.0 ) ).toVar();
					const swell = select( chain, pulse.sin().mul( 0.36 ).add( 0.76 ), float( 1.0 ) ).toVar();
					const dSwell = select( chain, pulse.cos().mul( 0.36 * 1.7 / PITCH ).div( wide ), float( 0.0 ) ).toVar();
					const raw = sqrt( p.mul( p ).add( v.mul( v ) ).add( 1e-6 ) ).toVar();
					const x = raw.div( swell ).toVar();
					const dx = t.mul( p.mul( dp ) ).add( b.div( wide ).add( n.yzw.mul( freq ) ).mul( v ) ).div( raw ).sub( t.mul( x.mul( dSwell ) ) ).div( swell ).toVar();

					If( x.lessThan( 1.0 + APRON ), () => {

						const shallow = mix( 1.0, 0.5, smoothstep( 0.04, 0.2, wide ) );
						const worn = mix( mix( 0.8, 0.5, age ), 1.0, fresh ).mul( seen ).mul( shallow ).toVar();
						const depth = worn.mul( 0.55 ).toVar(), lip = worn.mul( 0.17 ).toVar();
						const span = depth.add( lip ).toVar();
						const inner = x.mul( x ).mul( span ).sub( depth ).toVar();
						const thin = max( 0.0, sub( 1.0, x.sub( 1.0 ).div( APRON ) ) ).toVar();
						const outer = lip.mul( thin ).mul( thin ).mul( thin );
						const soft = span.mul( mix( mix( 0.35, 0.8, age ), 0.12, fresh ) ).add( 1e-6 ).toVar();
						const within = clamp( outer.sub( inner ).div( soft ).mul( 0.5 ).add( 0.5 ), 0.0, 1.0 ).toVar();
						const profile = mix( outer, inner, within ).sub( soft.mul( within ).mul( within.oneMinus() ) ).toVar();
						const dProfile = mix( lip.mul( thin ).mul( thin ).mul( - 3.0 / APRON ), x.mul( span ).mul( 2.0 ), within );

						const ends = max( 0.0, sub( 1.0, u.mul( u ) ) ).toVar();
						const lean = select( oval, float( 0.3 ), float( 0.6 ) );
						const envelope = select( chain, ends.mul( ends ), float( 1.0 ) ).toVar();
						const dEnvelope = select( chain, ends.mul( u ).mul( - 4.0 ).div( long ), float( 0.0 ) ).toVar();
						const grade = select( chain, envelope.mul( swell ), lean.mul( u ).add( 1.0 ) ).toVar();
						const dGrade = select( chain, dEnvelope.mul( swell ).add( envelope.mul( dSwell ) ), lean.div( long ) );

						const past = clamp( x.sub( 0.8 ).div( APRON + 0.2 ), 0.0, 1.0 ).toVar();
						const force = mix( 0.6, 1.0, fresh ).mul( seen ).toVar();
						const cover = sub( 1.0, past.mul( past ).mul( sub( 3.0, past.mul( 2.0 ) ) ) ).mul( force ).toVar();
						const wipe = cover.mul( envelope ).toVar();
						const dCover = past.mul( past.oneMinus() ).mul( - 6.0 / ( APRON + 0.2 ) ).mul( force ).mul( envelope );
						const kept = wipe.oneMinus().toVar();
						const sides = dx.mul( dProfile.mul( grade ).mul( wide ).sub( recent.x.mul( dCover ) ) );
						const path = t.mul( profile.mul( wide ).mul( dGrade ).sub( recent.x.mul( cover ).mul( dEnvelope ) ) );
						recent.assign( vec4( recent.x.mul( kept ).add( profile.mul( grade ).mul( wide ) ), recent.yzw.mul( kept ).add( sides ).add( path ) ) );

						const halo = thin.min( 1.0 );
						bright.assign( bright.mul( kept ).add( fresh.mul( fresh ).mul( halo ).mul( halo ).mul( seen ).mul( envelope ).mul( 0.7 ) ) );

						if ( light ) {

							shadow.mulAssign( kept );
							const inward = x.mul( x ).oneMinus().toVar();

							If( inward.greaterThan( 0.0 ), () => {

								const { toward, rise, relief } = light;
								const s = vec2( dot( toward, t ).mul( dp ), dot( toward, b ).div( wide ) ).div( swell ).toVar();
								const ss = max( dot( s, s ), 1e-6 ).toVar();
								const ps = p.mul( s.x ).add( v.mul( s.y ) ).div( swell ).toVar();
								const gap = sqrt( ps.mul( ps ).add( ss.mul( inward ) ) ).sub( ps ).div( ss ).add( wide.mul( 0.08 ) ).toVar();
								const angle = lip.sub( soft.mul( 0.25 ) ).sub( profile ).mul( grade ).mul( wide ).mul( relief ).div( gap ).sub( rise ).sub( gap.mul( 0.5 ) );
								shadow.assign( max( shadow, smoothstep( - 0.02, 0.05, angle ).mul( smoothstep( 0.0, 0.15, inward ) ).mul( seen ) ) );

							} );

						}

					} );

					If( oval, () => {

						const d = length( e ).add( 1e-6 ).toVar(), dir = e.div( d ).toVar();
						const side = dot( dir, b ).toVar();
						const ahead = dot( dir, t ).toVar();
						const wing = smoothstep( 0.45, 0.95, side.mul( side ).add( ahead.mul( 0.25 ) ) );
						const streak = smoothstep( - 0.9, 0.9, ahead.mul( 23.0 ).add( roll.y.mul( 31.0 ) ).sin().add( ahead.mul( 9.0 ).add( roll.z.mul( 31.0 ) ).sin().mul( 0.7 ) ) );
						const fall = sub( 1.0, d.div( reach ) ).toVar();
						bright.addAssign( wing.mul( streak ).mul( fall ).mul( fall ).mul( fresh.mul( fresh ) ).mul( seen ).mul( smoothstep( 0.9, 1.3, x ) ).mul( 1.6 ) );

					} );

				} );

			} );

		} );

	} );

}

/* Adds vec4( height, slope ) to cracked and returns the depth in a crack, 0–1; room, a value and its slope, is 0 where lava or fresh craters leave none */
export function addCracks( sp, salt, amount, age, broken, room, finest, cracked ) {

	const deep = float( 0.0 ).toVar();
	const leave = vec4( 1.0, 0.0, 0.0, 0.0 ).toVar(); // Value and slope
	const wear = mix( 1.0, 0.45, age ).toVar();
	const zone = slopeNoise( sp.mul( 1.3 ).add( vec3( 0.17, 0.59, 0.41 ) ), salt.add( uint( 50 ) ) ).toVar();

	/* k: the main crack, its branches, then two sunken strips */

	Loop( { start: int( 0 ), end: int( 4 ), type: 'int', condition: '<', name: 'k' }, ( { k } ) => {

		const strip = k.greaterThan( int( 1 ) ).toVar(), branch = k.equal( int( 1 ) ).toVar();
		const seed = salt.add( uint( 51 ) ).add( uint( k ).mul( uint( 4 ) ) ).toVar();
		const axis = normalize( cellVector( uvec3( 0 ), seed ).add( vec3( 0.0, 1e-3, 0.0 ) ) ).toVar();
		const off = dot( sp, axis ).sub( 0.21 ).toVar();

		const gain = select( strip, select( k.equal( int( 2 ) ), float( - 12.0 ), float( 12.0 ) ), float( 2.6 ) ).toVar();
		const start = select( strip, float( k ).mul( 0.2 ).add( 0.45 ), float( 0.86 ) ).sub( amount );
		const held = clamp( zone.x.mul( gain ).sub( start.mul( gain.abs() ) ).add( select( strip, float( 0.0 ), broken.mul( amount ) ) ), 0.0, 1.0 ).toVar();

		If( held.mul( room.x ).mul( leave.x ).greaterThan( 0.0 ).and( strip.not().or( off.abs().lessThan( 0.08 ) ) ), () => {

			const freq = select( strip, float( 6.1 ), select( branch, float( 2.9 ), float( 1.15 ) ) ).toVar();
			const at = sp.mul( freq ).add( vec3( 0.37, 0.71, 0.13 ) ).toVar();
			const f = slopeNoise( at, seed ).toVar();
			const d = off.add( f.x.mul( 0.05 ) ).toVar(), n = axis.add( f.yzw.mul( 0.05 * 6.1 ) ).toVar();
			const ahead = vec4( 1.0, 0.0, 0.0, 0.0 ).toVar(), widestHere = float( 1.0 ).toVar();
			const dHeld = zone.yzw.mul( step( 1e-6, held.mul( held.oneMinus() ) ).mul( gain ).mul( 1.3 ) ).toVar();

			If( strip.not(), () => {

				/* d is the distance to the noise's zero line; treating the steepness as constant is exact on the line */

				const flat = () => f.yzw.sub( sp.mul( dot( f.yzw, sp ) ) ).mul( freq );
				const steepest = ( slope ) => max( length( slope ), freq.mul( 0.35 ) );
				const fine = float( 3.3 ).toVar(), near = float( 0.25 ).toVar();
				const plain = flat().toVar();
				const gentle = steepest( plain ).toVar();
				const out = clamp( f.x.div( gentle ).sub( 0.05 ).div( 0.25 ), 0.0, 1.0 ).toVar();
				const clear = smoothstep( 0.35, 0.75, length( plain ).div( freq ) ).toVar(); // Where the noise is flat, its zero line tangles
				held.mulAssign( clear );
				dHeld.mulAssign( clear );

				Loop( { start: int( 1 ), end: int( 4 ), type: 'int', condition: '<', name: 'o' }, ( { o } ) => {

					/* Assumes finer octaves can't bring f from past near to within a crack's width of zero */

					If( f.x.abs().lessThan( near ), () => {

						f.addAssign( slopeNoise( at.mul( fine ), seed.add( uint( o ) ) ).mul( vec4( 1.0, vec3( fine ) ) ).mul( float( 0.46 ).div( fine ) ) );

					} );

					near.assign( select( o.equal( int( 1 ) ), float( 0.135 ), float( 0.1 ) ) );
					fine.mulAssign( 2.9 );

				} );

				const slope = flat().toVar();
				const steep = steepest( slope ).toVar();
				d.assign( f.x.div( steep ) );
				n.assign( slope.div( steep ) );
				widestHere.assign( float( 0.08 ).div( steep ) ); // Caps walls in |f|, below every near above

				/* Branches start inside the main crack, on one side, and thin out */

				const onset = clamp( f.x.div( 0.03 ), 0.0, 1.0 ).toVar();
				const inside = onset.mul( onset ).mul( sub( 3.0, onset.mul( 2.0 ) ) ).toVar();
				const left = out.mul( out ).mul( sub( 3.0, out.mul( 2.0 ) ) ).oneMinus().toVar();
				const dInside = slope.mul( onset.mul( onset.oneMinus() ).mul( 6.0 / 0.03 ) );
				const dLeft = plain.div( gentle ).mul( out.mul( out.oneMinus() ).mul( - 6.0 / 0.25 ) );
				ahead.assign( vec4( inside.mul( left ), dInside.mul( left ).add( dLeft.mul( inside ) ) ) );

			} );

			const full = held.mul( room.x ).toVar();
			const strength = vec4( full.mul( leave.x ), dHeld.mul( room.x ).add( room.yzw.mul( held ) ).mul( leave.x ).add( leave.yzw.mul( full ) ) ).toVar();
			const widest = select( strip, float( 0.03 ), select( branch, float( 0.015 ), float( 0.024 ) ) ).toVar();
			const wanted = strength.x.mul( widest ).toVar();
			const width = min( wanted, widestHere ).toVar();
			const seen = smoothstep( finest.mul( 0.5 ), finest.mul( 1.6 ), width ).toVar();

			If( seen.greaterThan( 0.0 ).and( d.abs().lessThan( width ) ), () => {

				const bed = select( strip, float( 0.62 ), float( 0.0 ) ).toVar();
				const s = d.abs().div( width ).toVar();
				const wall = clamp( s.sub( bed ).div( bed.oneMinus() ), 0.0, 1.0 ).toVar();
				const depth = wear.mul( seen ).mul( select( strip, float( 0.4 ), float( 0.8 ) ) ).toVar();
				const open = wall.mul( wall ).mul( sub( 3.0, wall.mul( 2.0 ) ) ).oneMinus().toVar();
				const dOpen = wall.mul( wall.oneMinus() ).mul( - 6.0 ).div( bed.oneMinus() );
				const dWidth = strength.yzw.mul( widest ).mul( step( wanted, widestHere ) ).toVar();
				cracked.subAssign( vec4( width.mul( open ), dWidth.mul( open ).add( n.mul( d.sign() ).sub( dWidth.mul( s ) ).mul( dOpen ) ) ).mul( depth ) );
				deep.assign( max( deep, open.mul( seen ).mul( select( strip, float( 0.3 ), float( 1.0 ) ) ).mul( wear ) ) );

			} );

			leave.assign( select( k.equal( int( 0 ) ), ahead, vec4( 1.0, 0.0, 0.0, 0.0 ) ) );

		} ).Else( () => {

			leave.assign( vec4( select( k.equal( int( 0 ) ), float( 0.0 ), float( 1.0 ) ), 0.0, 0.0, 0.0 ) );

		} );

	} );

	return deep;

}
