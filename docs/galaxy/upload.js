/* Never set DynamicDrawUsage on one of these: Three.js r188 then re-sends the whole buffer on every draw */
export function uploadFirst(attribute, count) {
  attribute.clearUpdateRanges();
  if (count === 0) return;
  attribute.addUpdateRange(0, count);
  attribute.needsUpdate = true;
}

// Bytes. The uniforms take about 64 KB, and any that don't fit the page get a separate buffer.
const PAGE = 1 << 18;
const STAGING = 1 << 21;

/* Firefox sends each writeBuffer to its GPU process as a separate message, and Three.js makes hundreds a frame */
export function batchUploads(device) {
  const { queue } = device;
  const createBuffer = device.createBuffer.bind(device);
  const createBindGroup = device.createBindGroup.bind(device);
  const writeBuffer = queue.writeBuffer.bind(queue);
  const submit = queue.submit.bind(queue);
  const align = device.limits.minUniformBufferOffsetAlignment;
  const UNIFORM = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;

  const page = createBuffer({ label: 'uniforms', size: PAGE, usage: UNIFORM });
  const uniforms = new Uint8Array(PAGE);
  let pageUsed = 0;
  let dirtyFrom = PAGE;
  let dirtyTo = 0;

  const staging = createBuffer({ label: 'staging', size: STAGING, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  const staged = new Uint8Array(STAGING);
  const destroyed = new WeakSet();
  let stagedUsed = 0;
  let copies = [];

  function flush() {
    if (dirtyTo > dirtyFrom) writeBuffer(page, dirtyFrom, uniforms, dirtyFrom, dirtyTo - dirtyFrom);
    dirtyFrom = PAGE;
    dirtyTo = 0;
    const live = copies.filter(({ buffer }) => !destroyed.has(buffer));
    copies = [];
    if (live.length) {
      writeBuffer(staging, 0, staged, 0, stagedUsed);
      const encoder = device.createCommandEncoder({ label: 'uploads' });
      for (const { from, buffer, to, size } of live) encoder.copyBufferToBuffer(staging, from, buffer, to, size);
      submit([encoder.finish()]);
    }
    stagedUsed = 0;
  }

  device.createBuffer = (descriptor) => {
    const room = Math.ceil(descriptor.size / align) * align;
    if (descriptor.usage === UNIFORM && pageUsed + room <= PAGE) {
      pageUsed += room;
      return { ...descriptor, pageOffset: pageUsed - room, destroy() {} };
    }
    const buffer = createBuffer(descriptor);
    const destroy = buffer.destroy.bind(buffer);
    buffer.destroy = () => { destroyed.add(buffer); destroy(); };
    return buffer;
  };

  device.createBindGroup = (descriptor) => createBindGroup({
    ...descriptor,
    entries: descriptor.entries.map(({ binding, resource }) => {
      const { pageOffset, size } = resource.buffer ?? {};
      if (pageOffset === undefined) return { binding, resource };
      return { binding, resource: { size, ...resource, buffer: page, offset: pageOffset + (resource.offset ?? 0) } };
    }),
  });

  queue.writeBuffer = (buffer, offset, data, start = 0, count) => {
    const unit = data.BYTES_PER_ELEMENT ?? 1;
    const size = count === undefined ? data.byteLength - start * unit : count * unit;
    const bytes = new Uint8Array(data.buffer ?? data, (data.byteOffset ?? 0) + start * unit, size);
    if (buffer.pageOffset !== undefined) {
      const at = buffer.pageOffset + offset;
      uniforms.set(bytes, at);
      dirtyFrom = Math.min(dirtyFrom, at);
      dirtyTo = Math.max(dirtyTo, at + size);
      return;
    }
    if (stagedUsed + size > STAGING) flush();
    if (size > STAGING) return writeBuffer(buffer, offset, data, start, count);
    staged.set(bytes, stagedUsed);
    copies.push({ from: stagedUsed, buffer, to: offset, size });
    stagedUsed += size;
  };

  queue.submit = (commands) => {
    flush();
    submit(commands);
  };
}
