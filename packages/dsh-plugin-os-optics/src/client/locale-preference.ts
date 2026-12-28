/**
 * Pinned dsh-client-locale (Harness #166). The locale service publishes a choice immediately,
 * then calls its form's set(). The form serializes writes and updates its snapshot before the
 * latest promise settles, including a recovery read on refusal. Until then, an unrelated refresh
 * can still notify the service with the previous language.
 *
 * The pinned service exposes no pending-write hook. Wrap only this instance's adoption and its
 * locale form, never their prototypes or the settings mirror. Remove at a runtime update that
 * handles pending choices itself. The regression runs against the published client bundle.
 */
interface LocaleForm {
  set(field: string, value: unknown): Promise<boolean>
}
interface LocaleClient {
  host: LocaleForm
  adopt(form: LocaleForm): void
}

export function keepPendingLocale(service: unknown): () => void {
  const locale = service as Partial<LocaleClient>
  const host = locale.host
  if (!host || typeof host.set !== 'function' || typeof locale.adopt !== 'function'
      || !Object.isExtensible(host) || !Object.isExtensible(locale)) return () => {}
  const set = host.set
  const adopt = locale.adopt
  let pending: Promise<boolean> | undefined
  const refresh = (form: LocaleForm) => {
    if (!pending) adopt.call(locale, form)
  }
  const write: LocaleForm['set'] = (field, value) => {
    const result = set.call(host, field, value)
    if (field === 'preference') {
      pending = result
      const settled = () => {
        if (pending !== result) return
        pending = undefined
        adopt.call(locale, host)
      }
      void result.then(settled, settled)
    }
    return result
  }
  host.set = write
  locale.adopt = refresh
  return () => {
    if (host.set === write) host.set = set
    if (locale.adopt === refresh) locale.adopt = adopt
    if (pending) {
      pending = undefined
      adopt.call(locale, host)
    }
  }
}
