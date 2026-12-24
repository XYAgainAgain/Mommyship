import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { cameraFar, cameraNear, positionGeometry, positionView, screenUV, texture, uniform, vec2, vec4, viewZToPerspectiveDepth } from 'three/tsl';

/* Everything drawn here is blurry enough for half size */
const SCALE = 0.5;
/* World units the shade's alpha spans */
const SHADE_RANGE = 4096;

/* Multiplies tints; alpha keeps the nearest layer's distance */
export function shadeMaterial(mat, tint) {
  mat.fragmentNode = vec4(tint.rgb, positionView.z.negate().div(SHADE_RANGE));
  mat.blending = THREE.CustomBlending;
  mat.blendSrc = THREE.DstColorFactor;
  mat.blendDst = THREE.ZeroFactor;
  mat.blendSrcAlpha = mat.blendDstAlpha = THREE.OneFactor;
  mat.blendEquationAlpha = THREE.MinEquation;
}

export function createBackdrop(renderer, scene) {
  const size = new THREE.Vector2();
  const texel = uniform(new THREE.Vector2());

  function quad(mat) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  /* 8 bits band once stretched. Keep the unused depth buffer, or the first draw recompiles compileAsync's pipelines. */
  const makeTarget = () => new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter
  });

  function createLayer() {
    const layer = new THREE.Scene();
    const raw = makeTarget(), target = makeTarget();

    /* Each tap lands on a texel corner, so four average a 4×4 block and cancel the ray dither */
    const tap = (x, y) => texture(raw.texture, screenUV.add(texel.mul(vec2(x, y))));
    const mat = new MeshBasicNodeMaterial();
    mat.vertexNode = vec4(positionGeometry.xy, 0, 1);
    mat.fragmentNode = tap(-0.5, -0.5).add(tap(1.5, -0.5)).add(tap(-0.5, 1.5)).add(tap(1.5, 1.5)).mul(0.25);
    mat.depthTest = mat.depthWrite = false;
    const soft = quad(mat);

    return {
      layer,
      /* The block average sits half a texel off center */
      view: texture(target.texture, screenUV.sub(texel.mul(0.5))),
      setSize(w, h) {
        raw.setSize(w, h);
        target.setSize(w, h);
      },
      render(camera) {
        renderer.setRenderTarget(raw);
        renderer.render(layer, camera);
        renderer.setRenderTarget(target);
        renderer.render(soft, camera);
      },
      compile(camera) {
        renderer.setRenderTarget(raw);
        const done = Promise.all([renderer.compileAsync(layer, camera), renderer.compileAsync(soft, camera)]);
        renderer.setRenderTarget(null);
        return done;
      }
    };
  }

  const back = createLayer(), shade = createLayer();
  shade.layer.background = new THREE.Color(1, 1, 1);

  const backMat = new MeshBasicNodeMaterial();
  /* On the far plane and drawn last, so covered pixels are skipped */
  backMat.vertexNode = vec4(positionGeometry.xy, 1, 1);
  backMat.fragmentNode = vec4(back.view.rgb, 1);
  backMat.depthWrite = false;
  const backQuad = quad(backMat);
  backQuad.renderOrder = 1000;

  const shadeMat = new MeshBasicNodeMaterial();
  shadeMat.vertexNode = vec4(positionGeometry.xy, 0, 1);
  shadeMat.fragmentNode = vec4(shade.view.rgb, 1);
  shadeMat.depthNode = viewZToPerspectiveDepth(shade.view.a.mul(-SHADE_RANGE), cameraNear, cameraFar);
  shadeMat.transparent = shadeMat.premultipliedAlpha = true;
  shadeMat.depthWrite = false;
  shadeMat.blending = THREE.MultiplyBlending;
  const shadeQuad = quad(shadeMat);
  /* Over the disk, under the markers */
  shadeQuad.renderOrder = 0.5;
  scene.add(backQuad, shadeQuad);

  let width = 0, height = 0;

  function render(camera) {
    renderer.getDrawingBufferSize(size);
    const w = Math.max(1, Math.ceil(size.x * SCALE)), h = Math.max(1, Math.ceil(size.y * SCALE));
    if (width !== w || height !== h) {
      width = w;
      height = h;
      back.setSize(w, h);
      shade.setSize(w, h);
      texel.value.set(1 / w, 1 / h);
    }
    const auto = renderer.autoClear;
    renderer.autoClear = true;
    back.render(camera);
    shadeQuad.visible = shade.layer.children.some((mesh) => mesh.visible);
    if (shadeQuad.visible) shade.render(camera);
    renderer.autoClear = auto;
    renderer.setRenderTarget(null);
  }

  const compile = (camera) => Promise.all([back.compile(camera), shade.compile(camera)]);

  return { layers: back.layer, shade: shade.layer, render, compile };
}
