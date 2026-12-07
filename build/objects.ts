// Things to use on the way: game objects that open or close a door when used, from the CMaNGOS classic-db scripts
// (dbscripts_on_go_use by spawn guid, dbscripts_on_go_template_use by entry; command 11 opens, 12 closes, datalong
// is the door's spawn guid). Doors the server opens in its own code (most boss doors) have no rows and are not here.
import { readTables, type Row } from './sqldump'
import { dumpFile, SOURCE, toMap } from './spawns'

export interface Toggle { name: string; action: 'open' | 'close'; u: number; v: number; h: number; startOpen: boolean }
export interface Usable { guid: number; name: string; u: number; v: number; h: number; toggles: Toggle[]; source: string }

const DOOR_SCRIPT = (r: Row): boolean => r.command === 11 || r.command === 12

export async function loadObjects(map: number): Promise<Usable[]> {
  const t = await readTables(await dumpFile(), {
    gameobject: (r) => r.map === map,
    gameobject_template: () => true,
    dbscripts_on_go_use: DOOR_SCRIPT,
    dbscripts_on_go_template_use: DOOR_SCRIPT,
  })
  const tpl = new Map(t.gameobject_template!.map((r) => [r.entry as number, r])), spawns = new Map(t.gameobject!.map((r) => [r.guid as number, r]))
  const at = (g: Row): { u: number; v: number; h: number } => {
    const [u, v] = toMap(g.position_x as number, g.position_y as number)
    return { u, v, h: g.position_z as number }
  }
  const out = new Map<number, Usable>()
  const add = (user: Row, r: Row): void => {
    const door = spawns.get(r.datalong as number)
    if (!door) return
    const u = out.get(user.guid as number) ?? { guid: user.guid as number, name: String(tpl.get(user.id as number)?.name), ...at(user), toggles: [], source: SOURCE }
    const dt = tpl.get(door.id as number)
    u.toggles.push({ name: String(dt?.name), action: r.command === 11 ? 'open' : 'close', ...at(door), startOpen: dt?.data0 === 1 })
    out.set(u.guid, u)
  }
  for (const r of t.dbscripts_on_go_use!) {
    const user = spawns.get(r.id as number)
    if (user) add(user, r)
  }
  for (const r of t.dbscripts_on_go_template_use!) for (const user of t.gameobject!.filter((g) => g.id === r.id)) add(user, r)
  return [...out.values()]
}
