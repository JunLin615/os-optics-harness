/**
 * The context length a local model server really runs a model with, as the server itself reports it. The runtime's
 * model listing carries none for these servers, and the number in the provider card is only what somebody typed there:
 * Ollama cuts a longer prompt without an error, so a conversation would lose its beginning and nobody would know.
 *
 * - vLLM, SGLang: `max_model_len` in `GET <base URL>/models`.
 * - Ollama: `context_length` of the loaded model in `GET /api/ps`.
 * - LM Studio: `config.context_length` of the loaded instance in `GET /api/v1/models`.
 *
 * Only plain-http addresses are asked, as local servers are; a cloud provider or a company gateway is not probed for
 * paths it does not have. No key is sent, so a server that wants one for these answers stays unknown.
 */

/** Longest wait for each answer: these are small local reads. */
const ANSWER_TIMEOUT_MS = 2000

type Row = Record<string, unknown>
const rows = (value: unknown, key: string): Row[] => {
  const list = (value as Row | null | undefined)?.[key]
  return Array.isArray(list) ? list.filter((r): r is Row => typeof r === 'object' && r !== null) : []
}
const length = (value: unknown): number | undefined => (Number.isInteger(value) && (value as number) > 0 ? value as number : undefined)

/**
 * Ask the server at `baseURL` for the context length of a model it has loaded.
 * @param baseURL - the route's endpoint.
 * @param model - the model ID the route uses.
 * @param fetcher - `fetch`.
 * @returns the length in tokens, or undefined when the server does not say.
 */
export async function servedContext(baseURL: string, model: string, fetcher: typeof fetch = fetch): Promise<number | undefined> {
  if (!/^http:\/\//i.test(baseURL)) return undefined
  const base = baseURL.replace(/\/+$/, '')
  const root = base.replace(/\/v1$/, '')
  const read = async (url: string): Promise<unknown> => {
    try {
      const response = await fetcher(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS) })
      return response.ok ? await response.json() : undefined
    } catch {
      return undefined
    }
  }
  const [listed, ollama, studio] = await Promise.all([read(`${base}/models`), read(`${root}/api/ps`), read(`${root}/api/v1/models`)])
  // Ollama serves `llama3` as `llama3:latest`.
  const named = (name: unknown): boolean => name === model || name === `${model}:latest`
  const loaded = rows(studio, 'models').flatMap(m => rows(m, 'loaded_instances').filter(i => i.id === model || m.key === model))
  return length(rows(listed, 'data').find(m => m.id === model)?.max_model_len)
    ?? length(rows(ollama, 'models').find(m => named(m.model) || named(m.name))?.context_length)
    ?? length((loaded[0]?.config as Row | undefined)?.context_length)
}
