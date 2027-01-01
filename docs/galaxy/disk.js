import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { diskStars } from './disk-stars.js';

import { main as diskVert, uTime } from './tsl/vert/galaxy-disk.tsl.js';
import { main as diskFrag } from './tsl/frag/galaxy-disk.tsl.js';

function buildDiskGeometry() {
  const { positions, colors, sizes, brightness, radii, count } = diskStars();
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv',       base.getAttribute('uv'));
  geo.setAttribute('normal',   base.getAttribute('normal'));
  geo.setAttribute('aOffset',     new THREE.InstancedBufferAttribute(positions.slice(0, count * 3), 3));
  geo.setAttribute('color',       new THREE.InstancedBufferAttribute(colors.slice(0, count * 3), 3));
  geo.setAttribute('aSize',       new THREE.InstancedBufferAttribute(sizes.slice(0, count), 1));
  geo.setAttribute('aBrightness', new THREE.InstancedBufferAttribute(brightness.slice(0, count), 1));
  geo.setAttribute('aRadius',     new THREE.InstancedBufferAttribute(radii.slice(0, count), 1));
  geo.instanceCount = count;

  return { geo, count };
}

export async function createDisk(scene) {
  const { geo, count } = buildDiskGeometry();

  const mat = new MeshBasicNodeMaterial();
  mat.positionNode = diskVert();
  mat.fragmentNode = diskFrag();
  mat.blending = THREE.AdditiveBlending;
  mat.depthWrite = false;
  mat.transparent = true;
  mat.side = THREE.DoubleSide;
  /* Additive blending needs no back-first pass */
  mat.forceSinglePass = true;

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  scene.add(mesh);

  function update(delta, elapsed) {
    uTime.value = elapsed;
  }

  return { mesh, update, count };
}
