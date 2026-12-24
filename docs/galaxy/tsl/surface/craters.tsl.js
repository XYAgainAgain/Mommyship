import { Break, clamp, dot, float, floor, If, int, length, Loop, max, min, mix, normalize, select, smoothstep, sqrt, step, sub, uint, uvec3, vec3, vec4 } from 'three/tsl';
import { cellVector, lattice, slopeNoise } from './rocky-shape.tsl.js';
import { addCracks, addGouges } from './scars.tsl.js';

const LEVELS = 11; // Crater sizes, one of them the rayed craters'
const WIDEST = 1.25; // Cell of the biggest basins, in planet radii
const NARROWING = 0.56;
const FLOODED = 4; // Lava covers the sizes before this one
const RAY_CELL = 1.3;
const SHORE = 0.005; // Height over which lava gives way to land
const RIM = 0.52; // Rim radius over a crater's reach
const FADE = 1.2; // Rims start to show at this many times the smallest visible size
const WOBBLE = 0.12;

/* In planet radii: vec4( height, slope ) */
export function lumps( sp, salt, amount ) {

	const broad = slopeNoise( sp.mul( 1.1 ).add( vec3( 0.37, 0.71, 0.13 ) ), salt.add( uint( 40 ) ) );
	const dents = slopeNoise( sp.mul( 2.3 ).add( vec3( 0.61, 0.17, 0.43 ) ), salt.add( uint( 41 ) ) );
	/* slopeNoise of a fixed point here faults the graphics driver on Apple chips */
	const axis = normalize( cellVector( uvec3( 0 ), salt.add( uint( 42 ) ) ).add( vec3( 0.0, 1e-3, 0.0 ) ) ).toVar();
	const along = dot( sp, axis ).toVar();
	const height = broad.x.mul( 1.1 ).add( dents.x.mul( 0.5 ) ).add( along.mul( along ).sub( 0.33 ).mul( 0.4 ) );
	const slope = broad.yzw.mul( 1.1 * 1.1 ).add( dents.yzw.mul( 0.5 * 2.3 ) ).add( axis.mul( along.mul( 0.8 ) ) );

	return vec4( height, slope ).mul( amount );

}

/* vec4( share of the radius added, slope ); bodyRadius in terrain.js mirrors this and lumps */
export function oddShape( sp, salt, amount ) {

	const shape = vec4( 0.0 ).toVar();

	If( amount.greaterThan( 0.0 ), () => {

		/* Keeps the tips off the mesh's poles */

		const aim = cellVector( uvec3( 0 ), salt.add( uint( 43 ) ) ).toVar();
		const roll = cellVector( uvec3( 0 ), salt.add( uint( 44 ) ) ).mul( 0.5 ).add( 0.5 ).toVar();
		const axis = normalize( vec3( aim.x, aim.y.mul( 0.25 ), aim.z ).add( vec3( 1e-3, 0.0, 0.0 ) ) ).toVar();
		const t = dot( sp, axis ).toVar();
		const radius = float( 1.0 ).toVar(), dRadius = float( 0.0 ).toVar();

		If( roll.x.lessThan( 0.36 ), () => {

			/* Two balls that meet at a neck */

			const bend = sqrt( t.mul( t ).add( 0.006 ) ).toVar();
			const lean = mix( 0.06, 0.2, roll.y ).toVar();
			const from = mix( 0.42, 0.52, roll.z ).add( lean.mul( t ) ).toVar();
			const y = from.mul( bend ).toVar();
			const ball = sqrt( y.mul( y ).add( 0.23 ) ).toVar();
			radius.assign( y.add( ball ) );
			dRadius.assign( radius.div( ball ).mul( lean.mul( bend ).add( from.mul( t ).div( bend ) ) ) );

		} ).ElseIf( roll.x.lessThan( 0.68 ), () => {

			/* A splinter */

			const wide = mix( 0.52, 0.66, roll.y ).toVar(), long = mix( 1.35, 1.55, roll.z ).toVar();
			const across = float( 1.0 ).div( wide.mul( wide ) ).toVar();
			const gain = float( 1.0 ).div( long.mul( long ) ).sub( across ).toVar();
			const g = across.add( gain.mul( t ).mul( t ) ).toVar();
			const oval = float( 1.0 ).div( sqrt( g ) ).toVar();
			const taper = t.mul( 0.14 ).add( 1.0 ).toVar();
			radius.assign( oval.mul( taper ) );
			dRadius.assign( oval.mul( 0.14 ).sub( oval.div( g ).mul( gain ).mul( t ).mul( taper ) ) );

		} ).Else( () => {

			/* One deep bite */

			const edge = mix( 0.42, 0.62, roll.y ).toVar();
			const gone = mix( 0.32, 0.44, roll.z ).toVar();
			const bowl = t.oneMinus().div( edge ).mul( gone.add( 0.07 ) ).sub( gone ).toVar();
			const lip = max( 0.0, t.add( 0.3 ) ).toVar();
			const plain = lip.mul( lip ).mul( 0.12 ).toVar();
			const soft = float( 0.16 );
			const within = clamp( plain.sub( bowl ).div( soft ).mul( 0.5 ).add( 0.5 ), 0.0, 1.0 ).toVar();
			radius.assign( mix( plain, bowl, within ).sub( soft.mul( within ).mul( within.oneMinus() ) ).add( 1.0 ) );
			dRadius.assign( mix( lip.mul( 0.24 ), gone.add( 0.07 ).div( edge ).negate(), within ) );

		} );

		shape.assign( vec4( radius.sub( 1.0 ), axis.mul( dRadius ) ).mul( amount ) );

	} );

	return shape;

}

/* In planet radii; finest is the smallest visible size. Only close-ups pass the last four. */
export function craterShape( sp, salt, craters, plains, gouges, finest, { cracks, sun, normal, relief } = {} ) {

	/* Same order as setTerrainUniforms() in terrain.js */

	const amount = craters.x, spread = craters.y, age = craters.z, simple = craters.w;
	const swell = slopeNoise( sp.mul( 1.9 ).add( vec3( 0.37, 0.71, 0.13 ) ), salt.add( uint( 30 ) ) );
	const hills = slopeNoise( sp.mul( 5.3 ).add( vec3( 0.53, 0.29, 0.83 ) ), salt.add( uint( 31 ) ) ).toVar();
	const base = vec4( swell.x.mul( 0.035 ), swell.yzw.mul( 0.035 * 1.9 ) ).add( vec4( hills.x.mul( 0.014 ), hills.yzw.mul( 0.014 * 5.3 ) ) ).toVar();
	const recent = vec4( 0.0 ).toVar(); // Halves with each size, so a crater wipes out only others about as big
	const bright = float( 0.0 ).toVar(), lava = float( 0.0 ).toVar(), shadow = float( 0.0 ).toVar();
	const young = vec4( 0.0 ).toVar(); // Value and slope; fresh craters hold few small ones
	const cracked = vec4( 0.0 ).toVar(), deep = float( 0.0 ).toVar(), broken = float( 0.0 ).toVar();
	const cell = float( WIDEST ).toVar();
	const light = sun && ( () => {

		const up = dot( sun, normal ).toVar();
		const level = sun.sub( normal.mul( up ) ).toVar();
		const flat = max( length( level ), 1e-4 ).toVar();
		return { toward: level.div( flat ).toVar(), rise: up.div( flat ).toVar(), relief };

	} )();

	Loop( { start: int( 0 ), end: int( LEVELS ), type: 'int', condition: '<' }, ( { i } ) => {

		/* The widest rim is RIM times half a cell, and the sphere's curve adds under 1% */

		If( i.greaterThan( int( FLOODED ) ).and( cell.mul( 0.505 * RIM / FADE ).lessThan( finest ) ), () => { Break(); } );

		base.addAssign( recent.mul( 0.5 ) );
		recent.mulAssign( 0.5 );
		const rayed = i.equal( int( FLOODED ) ).toVar();

		If( rayed, () => {

			const ground = base.add( recent ).toVar();
			const n = slopeNoise( sp.mul( 17.0 ), salt.add( uint( 32 ) ) );
			const ragged = vec4( n.x.mul( 0.006 ), n.yzw.mul( 0.006 * 17.0 ) ).add( ground ).toVar();
			const dry = clamp( ragged.x.sub( plains.x ).div( SHORE ).add( 0.5 ), 0.0, 1.0 ).toVar();
			const dDry = ragged.yzw.mul( step( 1e-6, dry.mul( dry.oneMinus() ) ).div( SHORE ) ).toVar();
			base.assign( vec4( mix( plains.x, ground.x, dry ), ground.yzw.mul( dry ).add( dDry.mul( ground.x.sub( plains.x ) ) ) ) );
			recent.assign( vec4( 0.0 ) );
			lava.assign( dry.oneMinus() );
			bright.mulAssign( dry );
			shadow.mulAssign( dry );
			young.assign( vec4( young.x.mul( dry ), young.yzw.mul( dry ).add( dDry.mul( young.x ) ) ) );

			if ( cracks ) {

				If( cracks.greaterThan( 0.0 ), () => {

					deep.assign( addCracks( sp, salt, cracks, age, broken, vec4( dry, dDry ).sub( young ).toVar(), finest, cracked ) );

				} );

			}

		} );

		/* At sizes that show before the loop can break off */

		If( gouges.greaterThan( 0.0 ).and( i.equal( int( 3 ) ).or( rayed ) ), () => {

			const size = select( rayed, float( 0.64 ), float( 1.2 ) ).toVar();
			addGouges( sp, salt.add( uint( i ) ).add( uint( 200 ) ).toVar(), size, gouges.mul( select( rayed, float( 0.55 ), float( 0.85 ) ) ).toVar(), age, finest, { recent, bright, shadow }, light );

		} );

		const size = select( rayed, float( RAY_CELL ), cell ).toVar();
		const levelSalt = salt.add( uint( i ) ).toVar();
		const small = max( 0.0, float( i ).sub( float( FLOODED ) ) ).toVar();
		const share = select( rayed, min( plains.y.mul( 5.0 ), 1.0 ).mul( 0.5 ), amount.mul( clamp( spread.mul( 2.0 ).add( float( i ).sub( 1.0 ).mul( 0.4 ) ), 0.0, 1.0 ) ).mul( sub( 1.0, small.mul( 0.06 ) ) ) ).toVar();
		const newest = min( float( i ).mul( 0.25 ).add( 0.45 ), 1.0 ).toVar();
		const q = sp.div( size ).add( vec3( 0.37, 0.71, 0.13 ) ).toVar();
		const low = floor( q.sub( 0.5 ) ).toVar();

		/* No crater reaches past half a cell, so the nearest eight cells hold all that touch this point */

		Loop( { start: int( 0 ), end: int( 8 ), type: 'int', condition: '<', name: 'n' }, ( { n } ) => {

			const at = low.add( vec3( n.bitAnd( int( 1 ) ), n.shiftRight( int( 1 ) ).bitAnd( int( 1 ) ), n.shiftRight( int( 2 ) ) ) ).toVar();
			const spot = lattice( at ).toVar();
			const jitter = cellVector( spot, levelSalt ).toVar();
			const away = at.add( 0.5 ).add( jitter.mul( 0.5 ) ).sub( q ).toVar();

			If( dot( away, away ).lessThan( 0.25 ), () => {

				const roll = cellVector( spot, levelSalt.add( uint( 64 ) ) ).mul( 0.5 ).add( 0.5 ).toVar();
				const center = sp.add( away.mul( size ) ).toVar();
				const far = length( center ).toVar();
				const e = sp.sub( center.div( far ) ).toVar();
				const chord = max( length( e ), 1e-6 ).toVar();
				const ball = size.mul( mix( 0.36, 0.5, roll.z ) ).toVar();
				const sunk = far.sub( 1.0 );
				const reach = sqrt( max( 0.0, ball.mul( ball ).sub( sunk.mul( sunk ) ).div( far ) ) ).toVar();

				If( roll.x.lessThan( share ).and( chord.lessThan( reach ) ), () => {

					const fresh = select( rayed, float( 1.0 ), roll.y.pow( mix( 1.0, 7.0, age ).add( small.mul( 0.25 ) ) ).mul( newest ) ).toVar();
					const rimShare = select( rayed, float( 0.1 ), float( RIM ) ).toVar();
					const rim = reach.mul( rimShare ).toVar();
					const room = young.x.mul( 0.85 ).oneMinus().toVar();
					const dSeen = young.yzw.mul( - 0.85 ).div( room ).toVar();
					const seen = smoothstep( finest.mul( FADE ), finest.mul( 3.5 ), rim ).mul( room ).toVar();

					/* x is the distance from the center in rim radii, bent so no rim is a perfect circle; dx is its slope */

					const u = e.div( chord ).toVar();
					const k1 = normalize( jitter.add( vec3( 0.013, 0.0, 0.0 ) ) ).toVar(), k2 = normalize( roll.sub( vec3( 0.487, 0.5, 0.5 ) ) ).toVar();
					const s1 = dot( u, k1 ).toVar(), s2 = dot( u, k2 ).toVar();
					const bend = s1.mul( s2 ).mul( WOBBLE ).add( 1.0 ).toVar();
					const x = chord.div( rim ).mul( bend ).toVar();
					const dx = u.mul( bend ).add( k1.sub( u.mul( s1 ) ).mul( s2 ).add( k2.sub( u.mul( s2 ) ).mul( s1 ) ).mul( WOBBLE ) ).div( rim ).toVar();

					const big = smoothstep( simple, simple.mul( 2.5 ), rim ).toVar();
					const worn = mix( mix( 0.75, 0.22, age ), mix( 1.0, 0.75, age ), fresh ).mul( seen ).toVar();
					const depth = mix( 0.4, 0.12, big ).mul( worn ).toVar();
					const lip = mix( 0.09, 0.05, big ).mul( worn ).toVar();
					const floorEdge = big.mul( 0.58 ).toVar();
					const wallScale = sub( 1.0, floorEdge ).toVar();
					const wall = max( 0.0, x.sub( floorEdge ) ).div( wallScale ).toVar();
					const slump = clamp( s1.add( s2.mul( 0.5 ) ).add( 0.6 ).div( 1.3 ), 0.0, 1.0 ).toVar();
					const steps = big.mul( fresh ).mul( 0.042 ).mul( step( wall, 1.0 ) ).toVar();
					const terraced = steps.mul( slump ).mul( slump ).mul( sub( 3.0, slump.mul( 2.0 ) ) ).toVar();
					const dTerraced = k1.sub( u.mul( s1 ) ).add( k2.sub( u.mul( s2 ) ).mul( 0.5 ) ).mul( steps.mul( slump ).mul( slump.oneMinus() ).mul( 6.0 / 1.3 ).div( chord ) );
					const wave = wall.mul( 15.708 ).toVar(); // 5π, so the last terrace ends at the rim
					const ripple = wave.sin().mul( wall ).toVar();
					const climb = wall.sub( ripple.mul( terraced ) ).toVar();
					const dClimb = step( 1e-6, wall ).mul( sub( 1.0, wave.sin().add( wave.mul( wave.cos() ) ).mul( terraced ) ) ).div( wallScale );
					const mound = max( 0.0, sub( 1.0, x.mul( x ).div( 0.06 ) ) ).toVar();
					const peak = depth.mul( big ).mul( step( 0.35, roll.z ) ).mul( 0.6 ).toVar();
					const inner = depth.negate().add( depth.add( lip ).mul( climb ).mul( climb ) ).add( peak.mul( mound ).mul( mound ) ).toVar();
					const dInner = depth.add( lip ).mul( climb ).mul( dClimb ).mul( 2.0 ).sub( peak.mul( mound ).mul( x ).mul( 4.0 / 0.06 ) );

					/* Ejecta thins to nothing before the reach ends */

					const apron = min( 1.3, float( 1.0 - WOBBLE ).div( rimShare ).sub( 1.0 ) ).toVar();
					const thin = max( 0.0, sub( 1.0, x.sub( 1.0 ).div( apron ) ) ).toVar();
					const outer = lip.mul( thin ).mul( thin ).mul( thin );
					const dOuter = lip.mul( thin ).mul( thin ).mul( - 3.0 ).div( apron );
					const soft = depth.add( lip ).mul( mix( mix( 0.5, 1.4, age ), 0.12, fresh ) ).add( 1e-6 ).toVar();
					const within = clamp( outer.sub( inner ).div( soft ).mul( 0.5 ).add( 0.5 ), 0.0, 1.0 ).toVar();
					const profile = mix( outer, inner, within ).sub( soft.mul( within ).mul( within.oneMinus() ) ).toVar();
					const dProfile = mix( dOuter, dInner, within );

					const edge = apron.add( 0.2 ).toVar();
					const past = clamp( x.sub( 0.8 ).div( edge ), 0.0, 1.0 ).toVar();
					const force = mix( 0.6, 1.0, fresh ).mul( seen ).toVar();
					const wipe = sub( 1.0, past.mul( past ).mul( sub( 3.0, past.mul( 2.0 ) ) ) ).mul( force ).toVar();
					const dWipe = past.mul( past.oneMinus() ).mul( - 6.0 ).div( edge ).mul( force );
					const kept = wipe.oneMinus().toVar();
					const across = dx.mul( dProfile.mul( rim ).sub( recent.x.mul( dWipe ) ) );
					const around = dTerraced.mul( depth.add( lip ).mul( climb ).mul( ripple ).mul( within ).mul( rim ).mul( - 2.0 ) );
					const thinned = dSeen.mul( profile.mul( rim ).sub( recent.x.mul( wipe ) ) );
					recent.assign( vec4( recent.x.mul( kept ).add( profile.mul( rim ) ), recent.yzw.mul( kept ).add( across ).add( around ).add( thinned ) ) );

					if ( cracks ) {

						If( deep.greaterThan( 0.0 ), () => {

							cracked.assign( vec4( cracked.x.mul( kept ), cracked.yzw.mul( kept ).sub( dx.mul( dWipe ).add( dSeen.mul( wipe ) ).mul( cracked.x ) ) ) );
							deep.mulAssign( kept );

						} );

						If( i.lessThan( int( 2 ) ).and( cracks.greaterThan( 0.0 ) ), () => { broken.assign( max( broken, smoothstep( 0.85, 1.05, x ).mul( smoothstep( 1.25, 1.8, x ).oneMinus() ).mul( 0.7 ) ) ); } );

					}

					const halo = min( thin, 1.0 );
					const dusting = fresh.mul( fresh ).mul( halo ).mul( halo ).mul( seen ).toVar();
					bright.assign( bright.mul( kept ).add( dusting ) );
					const dDusting = dx.mul( step( thin, 1.0 ).mul( halo ).mul( fresh ).mul( fresh ).mul( seen ).mul( - 2.0 ).div( apron ) ).add( dSeen.mul( dusting ) );
					young.assign( select( dusting.greaterThan( young.x ), vec4( dusting, dDusting ), young ) );

					if ( sun ) {

						const spotX = e.div( rim ).mul( bend ).toVar();
						const inward = dot( spotX, spotX ).oneMinus().toVar();
						shadow.mulAssign( kept );

						If( inward.greaterThan( 0.0 ), () => {

							/* How far the rim stands over this point toward the sun, less the ground's curve */

							const along = dot( spotX, light.toward ).toVar();
							const gap = sqrt( inward.add( along.mul( along ) ) ).sub( along ).add( 0.08 ).toVar();
							const angle = lip.sub( soft.mul( 0.25 ) ).sub( profile ).mul( relief ).div( gap ).sub( light.rise ).sub( gap.mul( rim ).mul( 0.5 ) );
							shadow.assign( max( shadow, smoothstep( - 0.02, 0.05, angle ).mul( smoothstep( 0.0, 0.15, inward ) ).mul( seen ) ) );

						} );

					}

					If( rayed, () => {

						const t = chord.div( reach ).toVar();
						const streak = smoothstep( - 0.05, 0.4, slopeNoise( u.mul( 5.5 ).add( roll.mul( 31.0 ) ), levelSalt ).x );
						bright.addAssign( max( streak, smoothstep( 0.12, 0.3, t ).oneMinus().mul( 0.8 ) ).mul( sub( 1.0, t ) ).mul( sub( 1.0, t.mul( t ) ) ).mul( plains.y ).mul( 1.5 ) );

					} );

				} );

			} );

		} );

		cell.mulAssign( select( rayed, float( 1.0 ), float( NARROWING ) ) );

	} );

	base.addAssign( recent.add( cracked ) );

	return { height: base.x, slope: base.yzw, bright, lava, shadow, deep };

}
