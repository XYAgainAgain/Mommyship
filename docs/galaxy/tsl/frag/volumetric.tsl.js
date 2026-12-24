import { abs, add, Break, cos, Discard, div, dot, exp, float, Fn, If, int, length, Loop, max, mix, mul, sin, smoothstep, sqrt, sub, uniform, varyingProperty, vec2, vec3, vec4 } from 'three/tsl';
import { dither } from '../glsl/dither.tsl.js';

const vRayOrigin = varyingProperty( 'vec3', 'vRayOrigin' );
const vRayDir = varyingProperty( 'vec3', 'vRayDir' );

export const uTime = uniform( float( 0 ) );

/* Radius 0.5, centered on the origin */

export const intersectSphere = /*@__PURE__*/ Fn( ( [ origin, dir ] ) => {

	const b = dot( origin, dir );
	const c = dot( origin, origin ).sub( 0.25 );
	const disc = b.mul( b ).sub( c );

	/* (1, −1) means a miss; no early Return(), which is invalid WGSL inside a lone If */
	const result = vec2( 1.0, - 1.0 ).toVar();

	If( disc.greaterThanEqual( 0.0 ), () => {

		const sq = sqrt( disc );
		result.assign( vec2( b.negate().sub( sq ), b.negate().add( sq ) ) );

	} );

	return result;

} );

function sampleCrescent(stormTex, p, t) {
	const grain = stormTex.sample(p.mul(1.35).add(vec3(0.21, 0.41, 0.09))).level(0).toVar();
	const plane = p.xz.sub(0.5).add(grain.ba.sub(0.5).mul(0.11)).toVar();
	const outer = length(plane.add(vec2(0.045, 0)).div(vec2(0.42, 0.46)));
	const hollow = length(plane.sub(vec2(0.145, -0.045)).div(vec2(0.31, 0.34))).toVar();
	const shell = smoothstep(0.73, 1.04, outer).oneMinus()
		.mul(smoothstep(0.87, 1.06, hollow));
	const billows = smoothstep(0.18, 0.72, grain.r).mul(0.65).add(0.35);
	const pulse = sin(t.mul(0.36).add(plane.y.mul(9))).mul(0.12).add(0.88);
	const rim = smoothstep(0.88, 1.10, hollow)
		.mul(smoothstep(1.11, 1.42, hollow).oneMinus()).mul(pulse);
	return vec2(shell.mul(billows).mul(1.45), rim);
}

const makeMarch = (crescent) => Fn( ( [ volTex, seedVal, color1, color2, densityVal, absorptionVal, brightnessVal, cameraDist, opacityVal, noiseOffset ] ) => {

	const tHit = intersectSphere( vRayOrigin, vRayDir ).toVar();
	tHit.x.assign( max( tHit.x, 0.0 ) );

	If( tHit.x.greaterThan( tHit.y ), () => {

		Discard();

	} );

	const steps = int( mix( 8.0, 24.0, smoothstep( 400.0, 800.0, cameraDist ).oneMinus() ) );
	const rayLength = tHit.y.sub( tHit.x );
	const stepSize = rayLength.div( float( steps ) );
	const pos = vRayOrigin.add( vRayDir.mul( tHit.x.add( stepSize.mul( dither() ) ) ) ).toVar();
	const accumDensity = float( 0.0 ).toVar();
	const accumColor = vec3( 0.0 ).toVar();
	const t = uTime.add( seedVal.mul( 100.0 ) );

	Loop( { start: 0, end: 24 }, ( { i } ) => {

		If( i.greaterThanEqual( steps ), () => {

			Break();

		} );

		const samplePos = pos.add( 0.5 ).toVar();

		const shell = crescent ? sampleCrescent(volTex, samplePos, t).toVar() : null;
		let density;
		if (shell) {
			density = shell.x.toVar();
		} else {
			const warp = vec3(
				sin( samplePos.y.mul( 2.0 ).add( t.mul( 0.15 ) ) ).mul( cos( samplePos.z.mul( 1.7 ).add( t.mul( 0.11 ) ) ) ).mul( 0.08 )
					.add( sin( samplePos.z.mul( 5.1 ).add( t.mul( 0.23 ) ) ).mul( 0.03 ) ),
				sin( samplePos.z.mul( 2.3 ).add( t.mul( 0.13 ) ) ).mul( cos( samplePos.x.mul( 1.5 ).add( t.mul( 0.09 ) ) ) ).mul( 0.05 )
					.add( cos( samplePos.x.mul( 4.7 ).add( t.mul( 0.19 ) ) ).mul( 0.02 ) ),
				sin( samplePos.x.mul( 1.9 ).add( t.mul( 0.17 ) ) ).mul( cos( samplePos.y.mul( 2.1 ).add( t.mul( 0.12 ) ) ) ).mul( 0.08 )
					.add( sin( samplePos.y.mul( 5.5 ).add( t.mul( 0.21 ) ) ).mul( 0.03 ) )
			);
			density = smoothstep(0.35, 0.75, volTex.sample(samplePos.add(warp).add(noiseOffset)).r).toVar();
		}

		const radialDist = length( pos.mul( 2.0 ) );
		const radialFade = sub( 1.0, smoothstep( 0.5, 1.0, radialDist ) );
		const yEdge = sub( 1.0, smoothstep( 0.3, 0.5, abs( pos.y.mul( 2.0 ) ) ) );
		density.mulAssign( radialFade.mul( yEdge ) );
		density.mulAssign( densityVal );
		const transmittance = exp( accumDensity.negate() );

		const localColor = shell
			? mix(color2, color1, shell.y)
			: mix(color1, color2, smoothstep(0.2, 0.8, radialDist));
		accumColor.addAssign( localColor.mul( density ).mul( transmittance ).mul( stepSize ).mul( brightnessVal ) );
		accumDensity.addAssign( density.mul( stepSize ) );

		If( accumDensity.greaterThan( 4.0 ), () => {

			Break();

		} );

		pos.addAssign( vRayDir.mul( stepSize ) );

	} );

	const alpha = sub( 1.0, exp( accumDensity.negate() ) );

	/* Dark nebulae blend by multiplying, emission by adding */

	const finalColor = vec4( 0.0 ).toVar();

	If( absorptionVal.greaterThan( 0.5 ), () => {

		/* An empty ray must not lend its distance to a cloud behind it */
		const strength = alpha.mul( opacityVal ).toVar();
		If( strength.lessThan( 0.005 ), () => { Discard(); } );
		finalColor.assign( vec4( mix( vec3( 1.0 ), color1, strength ), 1.0 ) );

	} ).Else( () => {

		finalColor.assign( vec4( accumColor, alpha.mul( opacityVal ) ) );

	} );

	return finalColor;

} );

export const main = makeMarch(false);
export const crescentMain = makeMarch(true);
