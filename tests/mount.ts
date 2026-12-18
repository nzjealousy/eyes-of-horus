type Keyed = { key?: string }
type Ui = { press(q: Keyed): Promise<unknown>; find(q: Keyed): Promise<unknown>; findAll(q: object): Promise<Keyed[]> }
const plain = (key: string | undefined) => key?.replace(/~\d+$/, '')

/** A mounted pane, found and pressed by plain key: a press on the desktop Gods pane re-keys its Buttons (pane.tsx `keyOf`). */
export async function plainKeys<T extends object>(mounted: Promise<T>): Promise<T> {
  const own = await mounted
  const ui = own as unknown as Ui
  const live = async (q: Keyed) =>
    q.key === undefined ? q : { ...q, key: (await ui.findAll({})).find(x => plain(x.key) === q.key)?.key ?? q.key }
  return {
    ...own,
    press: async (q: Keyed) => ui.press(await live(q)),
    find: async (q: Keyed) => ui.find(await live(q)),
    findAll: async (q: object) => (await ui.findAll(q)).map(x => (plain(x.key) === x.key ? x : { ...x, key: plain(x.key) })),
  }
}
