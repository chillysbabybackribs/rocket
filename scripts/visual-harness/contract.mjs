// Domain-neutral prototype contract. No app names, question matching or fixed answers.
const str = { type: 'string' }
const num = { type: 'number' }
const obj = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
export const schema = obj({
  mode: { type: 'string', enum: ['visual', 'text'] }, title: str, answer: str,
  nodes: { type: 'array', items: obj({ id: str, kind: { type: 'string', enum: ['box', 'text', 'arrow', 'ellipse'] }, x: num, y: num, width: num, height: num, text: str, color: str }) },
  scenes: { type: 'array', items: obj({ id: str, title: str, detail: str, x: num, y: num, width: num, height: num }) }
})
export function validateGuide(v, width = 1000, height = 700) {
  if (!v || !['visual','text'].includes(v.mode)) throw Error('Invalid response mode.')
  for (const k of ['title','answer']) if (typeof v[k] !== 'string' || v[k].length > 12000) throw Error('Invalid response text.')
  if (!Array.isArray(v.nodes) || v.nodes.length > 80 || !Array.isArray(v.scenes) || v.scenes.length > 12) throw Error('Too many nodes or scenes.')
  for (const [key, list] of [['nodes',v.nodes],['scenes',v.scenes]]) {
    const ids = new Set()
    for (const n of list) {
      if (typeof n.id !== 'string' || !n.id || ids.has(n.id)) throw Error('Scene and node IDs must be unique.')
      ids.add(n.id)
      if (![n.x,n.y,n.width,n.height].every(Number.isFinite) || n.x < 0 || n.y < 0 || n.width <= 0 || n.height <= 0 || n.x+n.width > width+.01 || n.y+n.height > height+.01) throw Error(`Invalid bounds for ${n.id}.`)
      if (key === 'nodes') {
        if (!['box','text','arrow','ellipse'].includes(n.kind) || typeof n.text !== 'string' || n.text.length > 1600 || !/^#[0-9a-f]{6}$/i.test(n.color)) throw Error('Invalid drawing node.')
      } else if (typeof n.title !== 'string' || typeof n.detail !== 'string' || n.title.length > 140 || n.detail.length > 6000) throw Error('Invalid scene text.')
    }
  }
  if (v.mode === 'visual' && !v.scenes.length) throw Error('A visual needs at least one scene.')
  return v
}
