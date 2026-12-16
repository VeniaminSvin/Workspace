import nspell from 'nspell'

type Speller = ReturnType<typeof nspell>

const spellers: Record<string, Speller> = {}
const personal = new Set<string>()
const CYR = /\p{Script=Cyrillic}/u

type Req =
  | { id: number; type: 'load'; lang: string; aff: string; dic: string }
  | { id: number; type: 'check'; words: string[] }
  | { id: number; type: 'suggest'; word: string }
  | { id: number; type: 'add'; word: string }

function pick(word: string): Speller | undefined {
  return spellers[CYR.test(word) ? 'ru' : 'en']
}

function ok(word: string): boolean {
  if (personal.has(word.toLowerCase())) return true
  const s = pick(word)
  if (!s) return true
  return s.correct(word)
}

self.onmessage = (e: MessageEvent<Req>) => {
  const m = e.data
  const reply = (data: unknown): void => (self as unknown as Worker).postMessage({ id: m.id, data })
  try {
    switch (m.type) {
      case 'load':
        spellers[m.lang] = nspell(m.aff, m.dic)
        reply(true)
        break
      case 'check':
        reply(m.words.filter((w) => !ok(w)))
        break
      case 'suggest':
        reply(pick(m.word)?.suggest(m.word) ?? [])
        break
      case 'add':
        personal.add(m.word.toLowerCase())
        reply(true)
        break
    }
  } catch (err) {
    reply(m.type === 'check' ? [] : m.type === 'suggest' ? [] : false)
    console.error(err)
  }
}
