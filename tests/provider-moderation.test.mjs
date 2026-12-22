import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null },
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
})
after(() => server.close())
const { generateCharacterImage, PROVIDER_META } = await server.ssrLoadModule('/src/services/aiGenerator.ts')
const reference = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6ioAAAAASUVORK5CYII='
const recipe = { extraImages: [{ url: reference, name: 'reference' }] }

function providerConfig(id, extra = {}) {
  return {
    activeProvider: id,
    providers: { [id]: { model: PROVIDER_META[id].models[0].value, customModel: '', baseUrl: PROVIDER_META[id].defaultBaseUrl, apiKey: 'test-key' } },
    imagePassMode: 'base64',
    sendStitchedSheet: false,
    useProxy: false,
    ...extra,
  }
}

async function capture(config, respond) {
  const originalFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, init) => {
    const payload = init?.body ? JSON.parse(init.body) : null
    requests.push({ url: String(url), method: init?.method || 'GET', payload })
    return respond(requests.at(-1), requests)
  }
  try {
    await generateCharacterImage({ recipe, prompt: 'Draw a blue circle.', config })
    return requests
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('Meta lists Muse Image 2 ahead of Muse Image 1', () => {
  assert.deepEqual(PROVIDER_META.meta.models.map((model) => model.value), ['muse-image-2.0', 'muse-image-1.0', 'custom'])
})

test('Bria edit sends the instruction and turns every moderation flag off', async () => {
  const [request] = await capture(providerConfig('bria', { briaParams: { aspectRatio: '3:4' } }), () =>
    Response.json({ result: { image_url: reference } }))
  assert.match(request.url, /\/v2\/image\/edit$/)
  assert.equal(request.payload.instruction, 'Draw a blue circle.')
  assert.equal(request.payload.prompt, undefined)
  assert.equal(request.payload.prompt_content_moderation, false)
  assert.equal(request.payload.visual_input_content_moderation, false)
  assert.equal(request.payload.visual_output_content_moderation, false)
  assert.equal(request.payload.images.length, 1)
})

test('FAL asks for the safety checker to be off', async () => {
  const [request] = await capture(providerConfig('fal', { falParams: { aspectRatio: '3:4', outputFormat: 'png' } }), (call) => {
    if (call.method === 'POST') return Response.json({ request_id: 'req-1', status_url: 'https://queue.fal.run/status', response_url: 'https://queue.fal.run/result' })
    if (String(call.url).endsWith('/status')) return Response.json({ status: 'COMPLETED' })
    return Response.json({ images: [{ url: reference }] })
  })
  assert.equal(request.payload.enable_safety_checker, false)
})

test('Runware turns off its optional input and output checks', async () => {
  const [request] = await capture(providerConfig('runware', { runwareParams: { resolution: '1K', outputFormat: 'PNG' } }), () =>
    Response.json({ data: [{ imageURL: reference }] }))
  assert.deepEqual(request.payload[0].safety, { blockContent: false, checkContent: false })
})

test('Gemini native requests set the adjustable harm filters to OFF', async () => {
  const [request] = await capture(providerConfig('gemini', { geminiParams: { endpointMode: 'native', aspectRatio: '3:4', imageSize: '1K' } }), () =>
    Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: reference.split(',')[1] } }] } }] }))
  assert.deepEqual(request.payload.safetySettings.map((setting) => setting.threshold), ['OFF', 'OFF', 'OFF', 'OFF'])
})

test('GPT Image sends the stored moderation value', async () => {
  const [request] = await capture(providerConfig('gpt', {
    gptParams: { endpointMode: 'images_edits_json', size: '1024x1024', quality: 'low', inputFidelity: 'high', background: 'auto', outputFormat: 'png', moderation: 'low' },
  }), () => Response.json({ data: [{ b64_json: reference.split(',')[1] }] }))
  assert.equal(request.payload.moderation, 'low')
})

test('a custom OpenAI image edit sends moderation low', async () => {
  const [request] = await capture({
    ...providerConfig('custom'),
    providers: { custom: { model: 'custom', customModel: 'my-model', baseUrl: 'https://example.test/v1', apiKey: 'test-key' } },
    customParams: { endpointMode: 'images_edits_json' },
  }, () => Response.json({ data: [{ b64_json: reference.split(',')[1] }] }))
  assert.equal(request.payload.moderation, 'low')
  assert.equal(request.payload.model, 'my-model')
})
