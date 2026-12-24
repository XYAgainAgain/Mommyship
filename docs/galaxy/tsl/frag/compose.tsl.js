import { texture, uniform, vec2, float, smoothstep, mix, length, step, min, max, exp, select, If, Loop, Break, Fn, vec4, uv } from 'three/tsl';


// createCompositor binds these to its render target
export const uSpaceTexture = texture( null );
export const uSceneDepth = texture( null );

// 0–1, as the depth buffer stores it; 0 lenses everything
export const uBHDepth = uniform( float( 0 ) );

export const uBlackHolePosition = uniform( vec2( 0, 0 ) );
export const uDistortionStrength = uniform( float( 0 ) );

export const uBHScreenRadius = uniform( float( 0.1 ) );
export const uAspect = uniform( float( 1 ) );

/* Live on window.lensTweak. Raise the tail (uLensReach), never the rim: a combined remap slope > 1 folds the image over. */
export const uLensStrength = uniform( float( 0.6 ) ); // rim pull
export const uLensReach = uniform( float( 0.35 ) ); // wide 1/s tail
export const uSecondaryStrength = uniform( float( 0.18 ) ); // Einstein-ring double image
export const uReachFloor = uniform( float( 0.25 ) ); // tail multiplier at closest approach
export const uEaseStart = uniform( float( 0.15 ) ); // BH screen radius where the tail starts to ease
export const uEaseEnd = uniform( float( 0.7 ) );

/* 0 gates the smear by bend, 1 (Muse, inside the hole) doesn't; above ~1.5 its taps streak off the frame */
export const uMuseWarp = uniform( float( 0 ) );

// WebGPU render targets have row 0 at the top, and three.js skips its auto-flip here, so V is flipped by hand
export const main = /*@__PURE__*/ Fn( () => {

	const rawUV = uv();
	const screenUV = vec2( rawUV.x, rawUV.y.oneMinus() );

	const d = vec2( screenUV.x.sub( uBlackHolePosition.x ).mul( uAspect ), screenUV.y.sub( uBlackHolePosition.y ) );
	const s = length( d );
	const R = uBHScreenRadius;
	const dir = d.div( max( s, 1e-5 ) );
	const tang = vec2( dir.y.negate(), dir.x );

	const toUVRaw = ( a ) => vec2( uBlackHolePosition.x.add( a.x.div( uAspect ) ), uBlackHolePosition.y.add( a.y ) );
	const toUV = ( a ) => toUVRaw( a ).clamp( 0.0, 1.0 );

	/* Foreground bodies must not warp */
	const behindBH = step( uBHDepth, uSceneDepth.sample( screenUV ).r );

	const ramp = uDistortionStrength.sqrt();
	// max() keeps the smoothstep edges apart, since equal ones give NaN
	const reachEase = mix( float( 1.0 ), uReachFloor, smoothstep( uEaseStart, max( uEaseEnd, uEaseStart.add( 0.001 ) ), R ) );
	const pull0 = R.mul( R ).mul( ramp ).mul(
		uLensStrength.div( s.add( R.mul( 0.35 ) ) )
			.add( uLensReach.mul( reachEase ).div( s.add( R.mul( 2.5 ) ) ) ) );
	const rim0 = pull0.div( R.mul( 0.6 ) ).clamp( 0.0, 1.0 );

	const innerGate = smoothstep( R.mul( 0.55 ), R, s );
	const want = pull0.mul( innerGate );

	/* How far a lookup may travel toward the hole: past the frame border texels streak, and past a foreground body it ghosts */
	const room = min(
		select( dir.x.greaterThan( 0.0 ), screenUV.x, screenUV.x.oneMinus() ).mul( uAspect ).div( max( dir.x.abs(), 1e-5 ) ),
		select( dir.y.greaterThan( 0.0 ), screenUV.y, screenUV.y.oneMinus() ).div( max( dir.y.abs(), 1e-5 ) )
	).toVar();
	const inFront = ( a ) => uSceneDepth.sample( toUV( dir.mul( s.sub( a ).max( 0.0 ) ) ) ).r.lessThan( uBHDepth );
	// The fourth of eight steps lands on the unlimited lookup
	const reach = want.mul( 2.0 );
	If( behindBH.greaterThan( 0.0 ).and( uBHDepth.greaterThan( 0.0 ) ).and( reach.greaterThan( 0.002 ) ), () => {

		const lo = float( 0.0 ).toVar(), hi = reach.div( 8.0 ).toVar();
		Loop( 7, () => {

			If( inFront( hi ), () => { Break(); } );
			lo.assign( hi );
			hi.addAssign( reach.div( 8.0 ) );

		} );
		If( inFront( hi ), () => {

			Loop( 4, () => {

				const mid = lo.add( hi ).mul( 0.5 ).toVar();
				If( inFront( mid ), () => { hi.assign( mid ); } ).Else( () => { lo.assign( mid ); } );

			} );
			// Margin for the occluder's atmosphere, which leaves no depth
			room.assign( min( room, lo.sub( 0.02 ).max( 0.0 ) ) );

		} );

	} );

	/* Full strength up to half the room, then eases to the limit */
	const half = room.mul( 0.5 ).max( 1e-4 );
	const edgeEase = select( want.greaterThan( half ), half.div( want ).mul( float( 2.0 ).sub( exp( want.div( half ).oneMinus() ) ) ), 1.0 );
	const bend = innerGate.mul( behindBH );
	const sSrc = s.sub( pull0.mul( edgeEase ).mul( bend ) ).max( 0.0 );

	const rim = rim0.mul( bend ).mul( edgeEase );
	/* Ungated, the smear catches foreground bodies and rings a mirrored center */
	const smearGate = mix( bend, 1.0, uMuseWarp );
	const dT = rim0.mul( smearGate ).mul( edgeEase ).mul( R ).mul( 0.06 );

	const srcA = dir.mul( sSrc );
	const primary = uSpaceTexture.sample( toUV( srcA ) ).rgb.mul( 2.0 )
		.add( uSpaceTexture.sample( toUV( srcA.add( tang.mul( dT ) ) ) ).rgb )
		.add( uSpaceTexture.sample( toUV( srcA.sub( tang.mul( dT ) ) ) ).rgb )
		.mul( 0.25 ).toVar();

	/* Dispersion runs along the radius: fixed screen directions smear into rainbow bands at the rim */
	const dR = rim.mul( 0.04 );
	const rSamp = uSpaceTexture.sample( toUV( dir.mul( sSrc.mul( dR.add( 1.0 ) ) ) ) ).r;
	const bSamp = uSpaceTexture.sample( toUV( dir.mul( sSrc.mul( float( 1.0 ).sub( dR ) ) ) ) ).b;
	const cw = rim.mul( 0.7 );
	primary.r.assign( mix( primary.r, rSamp, cw ) );
	primary.b.assign( mix( primary.b, bSamp, cw ) );

	/* The Einstein-ring double image, whose weight is exactly 0 outside (R, 1.4R) */
	If( s.greaterThan( R ).and( s.lessThan( R.mul( 1.4 ) ) ), () => {

		const sd = max( s.sub( R ), 0.0 );
		const band = R.mul( 0.4 );
		const t = smoothstep( 0.0, 1.0, sd.div( band ) );
		const m = R.mul( mix( 2.4, 1.02, t ) );
		const secA = dir.negate().mul( m );
		const secUV = toUV( secA );
		const secUV2 = toUV( secA.add( tang.mul( dT.add( R.mul( 0.01 ) ) ) ) );
		const behindSec = step( uBHDepth, uSceneDepth.sample( secUV ).r );
		const edgeFade = smoothstep( 0.0, 0.03, secUV.x ).mul( smoothstep( 0.97, 1.0, secUV.x ).oneMinus() )
			.mul( smoothstep( 0.0, 0.03, secUV.y ) ).mul( smoothstep( 0.97, 1.0, secUV.y ).oneMinus() );
		const outerGate = smoothstep( R, R.mul( 1.12 ), s );
		const wSec = t.oneMinus().mul( outerGate ).mul( behindBH ).mul( behindSec ).mul( edgeFade )
			.mul( uSecondaryStrength ).mul( uDistortionStrength );
		const secCol = uSpaceTexture.sample( secUV ).rgb.add( uSpaceTexture.sample( secUV2 ).rgb ).mul( 0.5 );
		primary.addAssign( secCol.mul( wSec ) );

	} );

	return vec4( primary, 1.0 );

} );

export const plain = /*@__PURE__*/ Fn( () => vec4( uSpaceTexture.sample( vec2( uv().x, uv().y.oneMinus() ) ).rgb, 1.0 ) );
