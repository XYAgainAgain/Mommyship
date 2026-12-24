import { bitAnd, bitXor, dot, float, floor, Fn, If, int, max, mix, mul, normalize, shiftRight, sqrt, step, sub, uint, uvec3, vec3, vec4 } from 'three/tsl';

/* rivers.js mirrors cellVector, slopeNoise, and rockyShape */

/* The same hash as PixelPlanetsPlus's hashCell; integer math, so every graphics card draws the same coastline */
const PRIMES = [ 0x9E3779B1, 0x85EBCA77, 0xC2B2AE3D ];
const SALT = 0x27D4EB2F;
export const lattice = ( cell ) => uvec3( uint( int( cell.x ) ), uint( int( cell.y ) ), uint( int( cell.z ) ) ).mul( uvec3( ...PRIMES ) );

/* −1 to 1; at is a lattice() point */
export const cellVector = /*@__PURE__*/ Fn( ( [ at, salt ] ) => {

	const h = bitXor( bitXor( at.x, at.y ), bitXor( at.z, salt.mul( uint( SALT ) ) ) ).toVar();
	h.assign( bitXor( h, shiftRight( h, uint( 15 ) ) ).mul( uint( 0x2C1B3C6D ) ) );
	h.assign( bitXor( h, shiftRight( h, uint( 12 ) ) ).mul( uint( 0x297A2D39 ) ) );
	h.assign( bitXor( h, shiftRight( h, uint( 15 ) ) ) );
	const ten = ( shift ) => float( bitAnd( shiftRight( h, uint( shift ) ), uint( 1023 ) ) );

	return vec3( ten( 0 ), ten( 10 ), ten( 20 ) ).div( 512.0 ).sub( 1.0 );

}, { at: 'uvec3', salt: 'uint', return: 'vec3' } );

const cornerOf = ( low, x, y, z ) => low.add( uvec3( x * PRIMES[ 0 ], y * PRIMES[ 1 ], z * PRIMES[ 2 ] ) );

/* vec4( value, gradient ) */
export const slopeNoise = /*@__PURE__*/ Fn( ( [ p, salt ] ) => {

	const i = floor( p ).toVar();
	const f = p.sub( i ).toVar();
	const low = lattice( i ).toVar();
	const u = f.mul( f ).mul( sub( 3.0, f.mul( 2.0 ) ) ).toVar();
	const du = f.mul( sub( 1.0, f ) ).mul( 6.0 ).toVar();

	const corner = ( x, y, z ) => {

		const c = vec3( x, y, z );
		const g = cellVector( cornerOf( low, x, y, z ), salt ).toVar();

		return vec4( dot( g, f.sub( c ) ), g );

	};

	const blend = ( a, b, k, dk, axis ) => mix( a, b, k ).add( vec4( 0.0, axis.mul( b.x.sub( a.x ).mul( dk ) ) ) ).toVar();
	const alongX = ( y, z ) => blend( corner( 0, y, z ).toVar(), corner( 1, y, z ).toVar(), u.x, du.x, vec3( 1, 0, 0 ) );
	const alongY = ( z ) => blend( alongX( 0, z ), alongX( 1, z ), u.y, du.y, vec3( 0, 1, 0 ) );

	return blend( alongY( 0 ), alongY( 1 ), u.z, du.z, vec3( 0, 0, 1 ) );

}, { p: 'vec3', salt: 'uint', return: 'vec4' } );

export const terrainFbm = ( p, salt ) => slopeNoise( p, salt ).x.mul( 0.5 ).add( slopeNoise( p.mul( 2.17 ), salt ).x.mul( 0.225 ) ).add( slopeNoise( p.mul( 4.7089 ), salt ).x.mul( 0.10125 ) );

/* vec4( value, gradient per unit of p ), peaking where the noise crosses zero; ridge (0–1) sharpens the crests */
export const ridged = /*@__PURE__*/ Fn( ( [ p, salt, ridge ] ) => {

	const n = slopeNoise( p, salt );
	const round = mix( 0.3, 0.02, ridge );
	const a = sqrt( n.x.mul( n.x ).add( round.mul( round ) ) );
	const r = max( 0.0, sub( 1.0, a.mul( 1.5 ) ) );

	return vec4( r.mul( r ), n.yzw.mul( r.mul( n.x ).div( a ).mul( - 3.0 ) ) );

}, { p: 'vec3', salt: 'uint', ridge: 'float', return: 'vec4' } );

/* bend( v ) is the Hessian × v, continuous across cells */
function bendNoise( p, salt ) {

	const i = floor( p ).toVar();
	const low = lattice( i ).toVar();
	const f = p.sub( i ).toVar();
	const u = f.mul( f ).mul( f ).mul( f.mul( f.mul( 6.0 ).sub( 15.0 ) ).add( 10.0 ) ).toVar();
	const du = f.mul( f ).mul( f.mul( f.sub( 2.0 ) ).add( 1.0 ) ).mul( 30.0 ).toVar();
	const ddu = f.mul( f.mul( f.mul( 2.0 ).sub( 3.0 ) ).add( 1.0 ) ).mul( 60.0 ).toVar();
	const value = float( 0.0 ).toVar();
	const gradient = vec3( 0.0 ).toVar();
	const diagonal = vec3( 0.0 ).toVar(); // xx, yy, zz
	const mixed = vec3( 0.0 ).toVar(); // xy, xz, yz

	for ( let n = 0; n < 8; n ++ ) {

		const c = vec3( n & 1, n >> 1 & 1, n >> 2 );
		const side = vec3( n & 1 ? 1 : - 1, n & 2 ? 1 : - 1, n & 4 ? 1 : - 1 );
		const g = cellVector( cornerOf( low, n & 1, n >> 1 & 1, n >> 2 ), salt ).toVar();
		const h = dot( g, f.sub( c ) ).toVar();
		const w = mix( u.oneMinus(), u, c ).toVar();
		const d = du.mul( side ).toVar();
		const dw = d.mul( w.yxx ).mul( w.zzy ).toVar();
		value.addAssign( w.x.mul( w.y ).mul( w.z ).mul( h ) );
		gradient.addAssign( g.mul( w.x.mul( w.y ).mul( w.z ) ).add( dw.mul( h ) ) );
		diagonal.addAssign( ddu.mul( side ).mul( w.yxx ).mul( w.zzy ).mul( h ).add( dw.mul( g ).mul( 2.0 ) ) );
		mixed.addAssign( d.xxy.mul( d.yzz ).mul( w.zyx ).mul( h ).add( dw.xxy.mul( g.yzz ) ).add( dw.yzz.mul( g.xxy ) ) );

	}

	const bend = ( v ) => diagonal.mul( v ).add( vec3( dot( mixed.xy, v.yz ), dot( mixed.xz, v.xz ), dot( mixed.yz, v.xy ) ) );

	return { value, gradient, bend };

}

export const LAND_GAIN = 1.4; // Continents and sea level, not mountain chains; repeated in rivers.js and planet-params.js's rollTerrain()
const CHAIN_FREQ = 1.7;

/* vec4( signed height, slope per unit of sp + sp × valley depth 0–1 ); the slope is tangent to sp, so dot( yzw, sp ) is the depth */
export const rockyShape = /*@__PURE__*/ Fn( ( [ sp, salt, land, range ] ) => {

	/* Same order as setTerrainUniforms() in terrain.js */

	const ridge = land.x, scale = land.y, landFreq = land.z.mul( 3.5 ).toVar(), stretch = land.w;
	const width = range.x, rangeHeight = range.y, gullies = range.z, mesa = range.w;
	const q = sp.mul( scale ).toVar();

	/* The offsets keep the lattice, where the noise is always 0, off the poles and axes */

	const p = q.mul( landFreq ).add( vec3( 0.37, 0.71, 0.13 ) ).toVar();
	const c0 = slopeNoise( p, salt );
	const c1 = slopeNoise( p.mul( 2.17 ), salt.add( uint( 1 ) ) ).toVar();
	const c2 = slopeNoise( p.mul( 4.7089 ), salt.add( uint( 2 ) ) ).toVar();
	const broad = c0.x.mul( 0.5 ).add( c1.x.mul( 0.225 ) ).toVar();
	const dBroad = c0.yzw.mul( 0.5 ).add( c1.yzw.mul( 0.225 * 2.17 ) ).mul( landFreq ).toVar();
	const height = broad.add( c2.x.mul( 0.10125 ) ).mul( LAND_GAIN ).toVar();
	const dc2 = c2.yzw.mul( landFreq.mul( 4.7089 ) ).toVar();
	const slope = dBroad.add( dc2.mul( 0.10125 ) ).mul( LAND_GAIN ).toVar();
	const valley = float( 0.0 ).toVar();

	/* Mountain chains crest on the zero lines of a slow noise and stop short of the coast */

	const t = broad.add( 0.11 ).div( 0.15 ).clamp( 0.0, 1.0 ).toVar();

	If( t.greaterThan( 0.0 ), () => {

		/* Squeezing the noise along an axis lines the chains up across it */

		const axis = normalize( cellVector( uvec3( 0 ), salt ).add( vec3( 0.0, 1e-3, 0.0 ) ) ).toVar();
		const squeeze = ( v ) => v.add( axis.mul( dot( axis, v ).mul( stretch ) ) );
		const b = bendNoise( squeeze( q ).mul( CHAIN_FREQ ).add( vec3( 0.61, 0.29, 0.83 ) ), salt.add( uint( 3 ) ) );
		const round = mix( 0.084, 0.004, ridge ).toVar();
		const across = b.value.add( c2.x.mul( 0.1 ) ).toVar();
		const off = sqrt( across.mul( across ).add( round.mul( round ) ) ).toVar();
		const near = max( 0.0, sub( 1.0, off.div( width ) ) ).toVar();

		const inland = t.mul( t ).mul( sub( 3.0, t.mul( 2.0 ) ) ).toVar();
		const dInland = dBroad.mul( t.mul( sub( 1.0, t ) ).mul( 6.0 / 0.15 ) ).toVar();
		const g = squeeze( b.gradient ).toVar();
		const dOff = g.mul( CHAIN_FREQ ).add( dc2.mul( 0.1 ) ).mul( across.div( off ) ).toVar();

		const wall = near.mul( 1.6 ).min( 1.0 ).toVar();
		const plate = mesa.mul( sub( 1.0, wall.mul( wall ).mul( sub( 3.0, wall.mul( 2.0 ) ) ) ) ).toVar();
		const dPlate = dOff.mul( mesa.mul( wall ).mul( sub( 1.0, wall ) ).mul( 6.0 * 1.6 ).div( width ) );
		height.addAssign( inland.mul( plate ) );
		slope.addAssign( dInland.mul( plate ).add( dPlate.mul( inland ) ) );

		If( near.greaterThan( 0.0 ), () => {

			/* No range rises where the slow noise is flat and near 0, since its zero line curls into blobs there */

			const gg = dot( b.gradient, b.gradient ).toVar();
			const dgg = squeeze( b.bend( b.gradient ) ).mul( 2.0 * CHAIN_FREQ ).toVar();
			const k = gg.add( b.value.mul( b.value ).mul( 5.0 ) ).div( 0.5 ).min( 1.0 ).toVar();
			const firm = k.mul( k ).mul( sub( 3.0, k.mul( 2.0 ) ) ).toVar();
			const dFirm = dgg.add( g.mul( b.value.mul( 10.0 * CHAIN_FREQ ) ) ).mul( k.mul( sub( 1.0, k ) ).mul( 6.0 / 0.5 ) );
			const flank = near.mul( near ).mul( firm ).toVar();
			const dFlank = dOff.mul( near.mul( firm ).mul( - 2.0 ).div( width ) ).add( dFirm.mul( near.mul( near ) ) );

			/* Sampling nearer the crest stretches the gullies downslope; pull() carries that point's gradient back to sp */

			const gully = ( freq, slant, layer ) => {

				const lean = stretch.add( 1.0 ).reciprocal().mul( slant ).toVar();
				const pull = ( v ) => v.sub( g.mul( dot( b.gradient, v ) ).add( squeeze( b.bend( v ) ).mul( b.value ) ).mul( lean ) );
				const n = slopeNoise( q.sub( b.gradient.mul( b.value.mul( lean ).div( CHAIN_FREQ ) ) ).mul( freq ), salt.add( uint( layer ) ) ).toVar();
				const soft = mix( 0.23, 0.03, ridge ).toVar();
				const a = sqrt( n.x.mul( n.x ).add( soft.mul( soft ) ) ).toVar();
				const y = a.sub( soft ).mul( 1.4 ).min( 1.0 ).toVar();
				const rate = sub( 1.3, y.mul( 0.6 ) ).mul( 1.4 ).mul( n.x ).div( a ).mul( step( y, 0.9999 ) );

				return { deep: y.mul( sub( 1.3, y.mul( 0.3 ) ) ).toVar(), slope: pull( n.yzw.mul( freq ).toVar() ).mul( rate ).toVar() };

			};

			const g1 = gully( 15.0, 1.6, 4 );
			const g2 = gully( 32.0, 1.4, 5 );

			const cut = g1.deep.mul( 0.95 ).add( g2.deep.mul( sub( 0.5, g1.deep.mul( 0.3 ) ) ) ).mul( gullies ).toVar();
			const dCut = g1.slope.mul( sub( 0.95, g2.deep.mul( 0.3 ) ) ).add( g2.slope.mul( sub( 0.5, g1.deep.mul( 0.3 ) ) ) ).mul( gullies );
			const below = off.div( off.add( 0.05 ) ).mul( 0.65 ).add( 0.35 ).toVar();
			const dBelow = dOff.mul( float( 0.65 * 0.05 ).div( off.add( 0.05 ).mul( off.add( 0.05 ) ) ) );
			const tilt = gg.div( gg.add( 0.4 ) ).toVar();
			const dTilt = dgg.mul( float( 0.4 ).div( gg.add( 0.4 ).mul( gg.add( 0.4 ) ) ) );
			const kept = sub( 1.0, cut.mul( below ).mul( tilt ) ).toVar();
			const dKept = dCut.mul( below.mul( tilt ) ).add( dBelow.mul( cut.mul( tilt ) ) ).add( dTilt.mul( cut.mul( below ) ) ).negate();

			const top = c1.x.mul( 0.8 ).add( 1.0 ).mul( rangeHeight.mul( 1.25 ) ).toVar();
			const dTop = c1.yzw.mul( landFreq.mul( rangeHeight ).mul( 0.8 * 1.25 * 2.17 ) );
			const rise = top.mul( flank ).mul( kept ).toVar();
			const dRise = dTop.mul( flank.mul( kept ) ).add( dFlank.mul( top.mul( kept ) ) ).add( dKept.mul( top.mul( flank ) ) );
			height.addAssign( inland.mul( rise ) );
			slope.addAssign( dInland.mul( rise ).add( dRise.mul( inland ) ) );
			valley.assign( g1.deep.mul( gullies ).mul( flank ).mul( inland ).mul( tilt ) );

		} );

	} );

	slope.mulAssign( scale );

	return vec4( height, slope.add( sp.mul( valley.sub( dot( slope, sp ) ) ) ) );

}, { sp: 'vec3', salt: 'uint', land: 'vec4', range: 'vec4', return: 'vec4' } );
